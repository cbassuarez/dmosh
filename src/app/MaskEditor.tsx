import { useEffect, useRef, useState } from 'react'
import type { EffectMask, MaskPoint } from '../mosh/selection'
import { decodeMaskFrame } from '../mosh/selection'
import { extractSourceFrames, type SourceFrames } from '../mosh/sourceFrames'
import { subjectTrackingUnavailable, trackSubject, type SubjectPrompt } from '../mosh/subjectTracking'

interface Props {
  file: File
  trim?: { start: number; end: number }
  onChange: (mask: EffectMask | undefined) => void
  onClose: () => void
  value?: EffectMask
}
type Tool = 'rectangle' | 'ellipse' | 'polygon' | 'subject'
const button = 'min-h-10 border border-neutral-400 px-3 py-1.5 font-mono text-xs disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-800'
const clamp = (n: number) => Math.max(0, Math.min(1, n))

export default function MaskEditor({ file, trim, onChange, onClose, value }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const sourceCanvas = useRef<HTMLCanvasElement>(null)
  const overlayCanvas = useRef<HTMLCanvasElement>(null)
  const imageBox = useRef<HTMLDivElement>(null)
  const drag = useRef<{ pointer: number; vertex: number }>()
  const activeJob = useRef<AbortController>()
  const alive = useRef(true)
  const sourceTask = useRef<Promise<SourceFrames>>()
  const [reading, setReading] = useState(true)
  const [aspect, setAspect] = useState(16 / 9)
  const [tool, setTool] = useState<Tool>(value?.kind ?? 'rectangle')
  const [points, setPoints] = useState<MaskPoint[]>(value && value.kind !== 'subject' ? value.points.map(p => ({ ...p })) : [])
  const [prompts, setPrompts] = useState<SubjectPrompt[]>([])
  const [backgroundPoint, setBackgroundPoint] = useState(false)
  const [invert, setInvert] = useState(!!value?.invert)
  const [tracked, setTracked] = useState<Extract<EffectMask, { kind: 'subject' }> | undefined>(value?.kind === 'subject' ? value : undefined)
  const [source, setSource] = useState<SourceFrames>()
  const [frame, setFrame] = useState(0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [unavailable, setUnavailable] = useState<string>()
  const [absent, setAbsent] = useState(0)
  const trimStart = trim?.start, trimEnd = trim?.end

  useEffect(() => {
    alive.current = true
    const modal = dialog.current
    modal?.showModal()
    void subjectTrackingUnavailable().then(reason => { if (alive.current) setUnavailable(reason) }).catch(() => { if (alive.current) setUnavailable('Subject tracking could not access the GPU. You can still draw an area.') })
    return () => { alive.current = false; activeJob.current?.abort(); modal?.close() }
  }, [file])

  useEffect(() => {
    let cancelled = false
    setReading(true); setSource(undefined); setFrame(0); setError('')
    const pending = extractSourceFrames(file, trimStart !== undefined && trimEnd !== undefined ? { start: trimStart, end: trimEnd } : undefined, 512)
    sourceTask.current = pending
    void pending.then(frames => {
      if (cancelled) return
      setSource(frames); setAspect(frames.width / frames.height)
    }).catch(failure => {
      if (!cancelled) setError(failure instanceof Error ? failure.message : 'The source frames could not be read.')
    }).finally(() => { if (!cancelled) setReading(false) })
    return () => { cancelled = true; activeJob.current?.abort() }
  }, [file, trimStart, trimEnd])

  useEffect(() => {
    if (!source || !sourceCanvas.current) return
    const canvas = sourceCanvas.current
    canvas.width = source.width
    canvas.height = source.height
    const context = canvas.getContext('2d')
    if (!context) return
    const rgba = new Uint8ClampedArray(source.width * source.height * 4)
    const rgb = source.frames[frame]
    for (let i = 0; i < rgba.length / 4; i++) { rgba[i * 4] = rgb[i * 3]; rgba[i * 4 + 1] = rgb[i * 3 + 1]; rgba[i * 4 + 2] = rgb[i * 3 + 2]; rgba[i * 4 + 3] = 255 }
    context.putImageData(new ImageData(rgba, source.width, source.height), 0, 0)
  }, [source, frame])

  useEffect(() => {
    const canvas = overlayCanvas.current
    if (!tracked || !canvas || tool !== 'subject') return
    canvas.width = tracked.width; canvas.height = tracked.height
    const context = canvas.getContext('2d')
    if (!context) return
    const gray = decodeMaskFrame(tracked, Math.min(frame, tracked.frames.length - 1))
    const rgba = new Uint8ClampedArray(gray.length * 4)
    const leaveClean = tracked.uncertainFrames?.includes(frame) || tracked.clearedFrames?.includes(frame)
    for (let i = 0; i < gray.length; i++) { rgba[i * 4] = 58; rgba[i * 4 + 1] = 220; rgba[i * 4 + 2] = 128; rgba[i * 4 + 3] = leaveClean ? 0 : Math.round((invert ? 255 - gray[i] : gray[i]) * 0.45) }
    context.putImageData(new ImageData(rgba, tracked.width, tracked.height), 0, 0)
  }, [tracked, frame, invert, tool])

  function pointAt(clientX: number, clientY: number): MaskPoint | undefined {
    const bounds = imageBox.current?.getBoundingClientRect()
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return
    return { x: clamp((clientX - bounds.left) / bounds.width), y: clamp((clientY - bounds.top) / bounds.height) }
  }

  function chooseTool(next: Tool) {
    activeJob.current?.abort()
    setTool(next); setPoints([]); setPrompts([]); setTracked(undefined); setError(''); setStatus(''); setFrame(0); setAbsent(0)
  }

  async function track() {
    const controller = new AbortController()
    activeJob.current?.abort(); activeJob.current = controller
    setBusy(true); setError(''); setStatus('Reading source frames…'); setTracked(undefined); setAbsent(0)
    let missing = 0
    try {
      const frames = source ?? await sourceTask.current!
      if (controller.signal.aborted || !alive.current) return
      setSource(frames); setAspect(frames.width / frames.height); setFrame(0)
      const result = await trackSubject(frames, prompts, { signal: controller.signal, onProgress: progress => {
        if (controller.signal.aborted || !alive.current) return
        if (progress.absent) missing++
        setStatus(progress.phase === 'model' ? `Loading tracking model · ${progress.completed} of ${progress.total} files` : `Tracking frame ${progress.completed - 1} · ${progress.total} source frames${progress.uncertain ? ' · uncertain, left clear' : progress.absent ? ' · subject absent' : ''}`)
      } })
      if (controller.signal.aborted || !alive.current) return
      setTracked(result); setAbsent(missing); setStatus('Review the mask across the clip before applying it.')
    } catch (failure) {
      if (!controller.signal.aborted && alive.current) { setError(failure instanceof Error ? failure.message : 'Subject tracking failed.'); setStatus('') }
    } finally { if (alive.current && activeJob.current === controller) setBusy(false) }
  }

  const polygonArea = points.length >= 3 ? Math.abs(points.reduce((sum, p, i) => { const next = points[(i + 1) % points.length]; return sum + p.x * next.y - next.x * p.y }, 0)) / 2 : 0
  const valid = !!source && (tool === 'subject' ? !!tracked : tool === 'polygon' ? polygonArea > 0.00001 : points.length === 2 && Math.abs(points[0].x - points[1].x) > 0.002 && Math.abs(points[0].y - points[1].y) > 0.002)
  const a = points[0], b = points[1]
  const visiblePoints = tool === 'subject' ? prompts : points
  const left = a && b ? Math.min(a.x, b.x) : 0, right = a && b ? Math.max(a.x, b.x) : 0
  const top = a && b ? Math.min(a.y, b.y) : 0, bottom = a && b ? Math.max(a.y, b.y) : 0
  const areaPath = tool === 'polygon' ? `${points.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join('')}Z`
    : tool === 'ellipse' ? `M${left},${(top + bottom) / 2}a${(right - left) / 2},${(bottom - top) / 2} 0 1,0 ${right - left},0a${(right - left) / 2},${(bottom - top) / 2} 0 1,0 ${left - right},0Z`
      : `M${left},${top}H${right}V${bottom}H${left}Z`

  return <dialog ref={dialog} aria-labelledby="mask-title" onCancel={event => { event.preventDefault(); onClose() }} onKeyDown={event => event.stopPropagation()} className="fixed inset-x-0 top-4 m-0 mx-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-3xl overflow-y-auto border border-neutral-400 bg-white p-4 text-neutral-800 backdrop:bg-black/50 sm:p-6">
    <div className="mb-4 flex items-center justify-between gap-4"><h2 id="mask-title" className="font-mono text-base">Effect area</h2><button type="button" onClick={onClose} className={button} aria-label="Close effect area">Close</button></div>
    <div className="mb-3 flex flex-wrap gap-2" aria-label="Area tools">{(['rectangle', 'ellipse', 'polygon', 'subject'] as Tool[]).map(kind => <button key={kind} type="button" disabled={busy || (kind === 'subject' && !!unavailable)} aria-pressed={tool === kind} onClick={() => chooseTool(kind)} className={`${button} ${tool === kind ? 'bg-neutral-800 text-white' : ''}`}>{kind === 'subject' ? 'Track subject' : kind[0].toUpperCase() + kind.slice(1)}</button>)}</div>
    <p id="mask-instructions" className="mb-3 text-sm text-neutral-600">{tool === 'subject' ? 'Click the subject in the first frame. Add background points to exclude nearby objects, then track.' : tool === 'polygon' ? 'Click at least three corners. Drag a point to adjust it.' : 'Drag between two corners. Drag either handle to adjust the area.'}</p>
    <div className="flex max-h-[48dvh] justify-center overflow-hidden bg-black">
      <div ref={imageBox} style={{ aspectRatio: aspect, width: `min(100%, ${48 * aspect}dvh)`, position: 'relative', flexShrink: 0 }}>
        <canvas ref={sourceCanvas} hidden={!source} aria-hidden style={{ display: source ? 'block' : 'none', width: '100%', height: '100%' }} />
        {reading && <p role="status" className="absolute inset-0 flex items-center justify-center px-4 text-center text-sm text-white">Reading source frames…</p>}
        <canvas ref={overlayCanvas} hidden={tool !== 'subject' || !tracked} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" />
        <svg viewBox="0 0 1 1" preserveAspectRatio="none" role="img" aria-label="Effect area on source image" aria-describedby="mask-instructions" className="absolute inset-0 h-full w-full touch-none" style={{ cursor: busy ? 'wait' : 'crosshair' }}
          onPointerDown={event => {
            if (busy || !source || !event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return
            const point = pointAt(event.clientX, event.clientY)
            if (!point) return
            event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId)
            if (tool === 'subject') { setTracked(undefined); setPrompts(old => [...old, { ...point, label: backgroundPoint ? 0 : 1 }]); setStatus(''); return }
            const bounds = imageBox.current!.getBoundingClientRect()
            const vertex = points.findIndex(p => Math.hypot((p.x - point.x) * bounds.width, (p.y - point.y) * bounds.height) < 18)
            if (vertex >= 0) drag.current = { pointer: event.pointerId, vertex }
            else if (tool === 'polygon') { setPoints(old => [...old, point]); drag.current = { pointer: event.pointerId, vertex: points.length } }
            else { setPoints([point, point]); drag.current = { pointer: event.pointerId, vertex: 1 } }
          }}
          onPointerMove={event => { if (drag.current?.pointer !== event.pointerId) return; const point = pointAt(event.clientX, event.clientY); if (point) { const vertex = drag.current.vertex; setPoints(old => old.map((p, i) => i === vertex ? point : p)) } }}
          onPointerUp={() => { drag.current = undefined }} onPointerCancel={() => { drag.current = undefined }} onLostPointerCapture={() => { drag.current = undefined }}>
          {tool !== 'subject' && <>
            {valid && <path d={invert ? `M0,0H1V1H0Z${areaPath}` : areaPath} fill="#3adc80" fillOpacity=".3" fillRule="evenodd" />}
            {tool === 'rectangle' && a && b && <rect x={left} y={top} width={right - left} height={bottom - top} fill="none" stroke="#fff" strokeWidth=".003" />}
            {tool === 'ellipse' && a && b && <ellipse cx={(a.x + b.x) / 2} cy={(a.y + b.y) / 2} rx={(right - left) / 2} ry={(bottom - top) / 2} fill="none" stroke="#fff" strokeWidth=".003" />}
            {tool === 'polygon' && <polygon points={points.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke="#fff" strokeWidth=".003" />}
          </>}
          {visiblePoints.map((point, i) => <circle key={i} cx={point.x} cy={point.y} r=".012" fill={tool === 'subject' && prompts[i].label === 0 ? '#ef4444' : '#fff'} stroke="#111" strokeWidth=".003" />)}
        </svg>
      </div>
    </div>
    {source && tracked && <label className="mt-3 block font-mono text-xs">Review frame {frame} · {source.frames.length} source frames<input type="range" min={0} max={source.frames.length - 1} value={frame} aria-label="Review tracked frame" onChange={event => setFrame(Number(event.target.value))} className="mt-2 block w-full" /></label>}
    {source && tracked && tool === 'subject' && <div className="mt-2 flex flex-wrap items-center gap-3">
      <button type="button" disabled={busy || tracked.clearedFrames?.includes(frame)} className={button} onClick={() => setTracked(old => old ? { ...old, clearedFrames: [...(old.clearedFrames ?? []), frame], uncertainFrames: old.uncertainFrames?.filter(index => index !== frame) } : old)}>Leave this frame clean</button>
      {!!tracked.uncertainFrames?.length && <label className="text-xs">Review uncertain frame <select aria-label="Jump to uncertain frame" value={tracked.uncertainFrames.includes(frame) ? frame : ''} onChange={event => { if (event.target.value !== '') setFrame(Number(event.target.value)) }} className="ml-2 min-h-10 border border-neutral-400 bg-white px-2 font-mono"><option value="">Choose frame</option>{tracked.uncertainFrames.map(index => <option key={index} value={index}>{index}</option>)}</select></label>}
    </div>}
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" checked={invert} disabled={busy} onChange={event => setInvert(event.target.checked)} /> Affect outside the selection</label>
      <button type="button" disabled={busy || (tool !== 'polygon' && tool !== 'subject' && points.length >= 2)} onClick={() => { if (tool === 'subject') { setPrompts(old => [...old, { x: 0.5, y: 0.5, label: backgroundPoint ? 0 : 1 }]); setTracked(undefined) } else setPoints(old => [...old, tool === "polygon" ? [{ x: 0.25, y: 0.25 }, { x: 0.75, y: 0.25 }, { x: 0.75, y: 0.75 }, { x: 0.25, y: 0.75 }][old.length % 4] : { x: old.length ? 0.75 : 0.25, y: old.length ? 0.75 : 0.25 }]) }} className={button}>Add point</button>
      <button type="button" disabled={busy || !visiblePoints.length} onClick={() => { if (tool === 'subject') { setPrompts(old => old.slice(0, -1)); setTracked(undefined) } else setPoints(old => old.slice(0, -1)) }} className={button}>Undo point</button>
      <button type="button" disabled={busy} onClick={() => { setPoints([]); setPrompts([]); setTracked(undefined); setStatus(''); setError('') }} className={button}>Clear</button>
    </div>
    {visiblePoints.length > 0 && <fieldset disabled={busy} className="mt-2 flex flex-wrap items-center gap-3 text-xs"><legend className="mb-1 font-mono">Last point · % of source image</legend>{(['x', 'y'] as const).map(axis => <label key={axis}>{axis.toUpperCase()} <input type="number" min={0} max={100} step={0.1} value={Number((visiblePoints[visiblePoints.length - 1][axis] * 100).toFixed(1))} onChange={event => { if (event.target.value === '' || !Number.isFinite(event.target.valueAsNumber)) return; const n = clamp(event.target.valueAsNumber / 100); if (tool === 'subject') { setPrompts(old => old.map((p, i) => i === old.length - 1 ? { ...p, [axis]: n } : p)); setTracked(undefined) } else setPoints(old => old.map((p, i) => i === old.length - 1 ? { ...p, [axis]: n } : p)) }} className="ml-1 w-20 border border-neutral-400 px-2 py-1.5 font-mono" /></label>)}</fieldset>}
    {tool === 'subject' && <div className="mt-3 border-t border-neutral-300 pt-3"><label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" checked={backgroundPoint} disabled={busy} onChange={event => setBackgroundPoint(event.target.checked)} /> Add background points</label><p className="mb-3 text-xs text-neutral-500">Downloads an 83 MB tracking model once and caches it when storage is available. Your video stays on this device. Tracking can lose an object; review every frame.</p><button type="button" disabled={busy || reading || !source || !prompts.some(p => p.label === 1) || !!unavailable} onClick={() => void track()} className={button}>Track selected subject</button>{busy && <button type="button" onClick={() => { activeJob.current?.abort(); setStatus('Cancelling…') }} className={`${button} ml-2`}>Cancel tracking</button>}</div>}
    {unavailable && <p className="mt-3 text-xs text-neutral-500">{unavailable}</p>}
    {status && <p role="status" className="mt-3 text-sm">{status}</p>}
    {!!absent && tracked && <p className="mt-2 text-xs text-neutral-600">The model reports the subject absent in {absent} frames. Check these areas with the frame slider.</p>}
    {!!tracked?.uncertainFrames?.length && <p role="alert" className="mt-3 break-words text-sm text-amber-800">Tracking was uncertain on frames {tracked.uncertainFrames.join(', ')}. These frames stay clean, including when affecting outside the selection. Review them before applying. Leave this frame clean confirms a frame.</p>}
    {!!tracked?.clearedFrames?.length && <p className="mt-2 text-xs text-neutral-600">Confirmed clean frames: {tracked.clearedFrames.join(', ')}. These frames receive no effect, including when affecting outside the selection.</p>}
    {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
    <div className="mt-4 flex flex-wrap justify-end gap-2"><button type="button" disabled={busy} onClick={() => { onChange(undefined); onClose() }} className={button}>Remove area</button><button type="button" disabled={busy || !valid} onClick={() => { const mask: EffectMask = tool === 'subject' ? { ...tracked!, invert } : { kind: tool, points, invert }; onChange(mask); onClose() }} className={`${button} bg-neutral-800 text-white`}>Apply area</button></div>
  </dialog>
}
