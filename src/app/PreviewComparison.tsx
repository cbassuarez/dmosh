import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { Pause, Play } from 'lucide-react'
import { formatTime } from './mediaInfo'
import './previewComparison.css'

export interface PreviewPair {
  key: string
  referenceUrl: string
  resultUrl?: string
  referenceTrim?: { start: number; end: number }
  matchedReference?: boolean
  aspectRatio?: number
  sourceStart?: number
  comparisonNote?: string
  referenceLabel?: string
}

interface Props {
  pair: PreviewPair
  pendingPair?: PreviewPair | null
  active?: boolean
  seekTime?: number
  resultLabel?: string
  onReady?: (key: string) => void
  onError?: (key: string, message: string) => void
}

interface MediaPair {
  reference: HTMLVideoElement | null
  result: HTMLVideoElement | null
  notified: boolean
}

const endOf = (video: HTMLVideoElement, limit?: number) => Math.max(0, Math.min(
  Number.isFinite(video.duration) ? video.duration : Infinity,
  limit ?? Infinity,
) - 0.001)

/** Both images occupy one fitted rectangle; output time owns the transport. */
export default function PreviewComparison({ pair, pendingPair, active = true, seekTime, resultLabel = 'Preview', onReady, onError }: Props) {
  const slot = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const media = useRef(new Map<string, MediaPair>())
  const pointer = useRef<number | null>(null)
  const [position, setPosition] = useState(50)
  const [playing, setPlaying] = useState(() => !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [reportedRatio, setReportedRatio] = useState(16 / 9)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [playbackNote, setPlaybackNote] = useState('')
  const callbacks = useRef({ onReady, onError })
  callbacks.current = { onReady, onError }
  const ratio = pair.aspectRatio && Number.isFinite(pair.aspectRatio) && pair.aspectRatio > 0 ? pair.aspectRatio : reportedRatio

  const elements = (key: string) => {
    let value = media.current.get(key)
    if (!value) {
      value = { reference: null, result: null, notified: false }
      media.current.set(key, value)
    }
    return value
  }

  useLayoutEffect(() => {
    const element = slot.current
    if (!element) return
    const fit = () => {
      const { width, height } = element.getBoundingClientRect()
      if (!(width > 0 && height > 0)) return
      const fittedWidth = Math.min(width, height * ratio)
      setSize({ width: fittedWidth, height: fittedWidth / ratio })
    }
    fit()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', fit)
      return () => window.removeEventListener('resize', fit)
    }
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ratio])

  const ready = (candidate: PreviewPair) => {
    const value = elements(candidate.key)
    if ((!candidate.comparisonNote && (!value.reference || value.reference.readyState < 2 || value.reference.seeking)) || (candidate.resultUrl && (!value.result || value.result.readyState < 2 || value.result.seeking))) return
    const image = candidate.comparisonNote ? value.result : value.reference
    if (candidate.key === pair.key && image?.videoWidth && image.videoHeight) {
      setReportedRatio(image.videoWidth / image.videoHeight)
    }
    if (!value.notified) {
      value.notified = true
      callbacks.current.onReady?.(candidate.key)
    }
  }

  const seek = (value: number) => {
    const videos = media.current.get(pair.key)
    if (!videos) return
    const start = pair.referenceTrim?.start ?? 0
    if (videos.result && Number.isFinite(videos.result.duration)) videos.result.currentTime = Math.min(value, endOf(videos.result))
    if (videos.reference) {
      const referenceTime = Math.min(start + value, endOf(videos.reference, pair.referenceTrim?.end))
      if (Number.isFinite(referenceTime)) videos.reference.currentTime = referenceTime
    }
    setTime(value)
  }

  const metadata = (video: HTMLVideoElement, candidate: PreviewPair, original: boolean) => {
    const offset = original ? candidate.referenceTrim?.start ?? 0 : 0
    const elapsed = candidate.key === pair.key && seekTime !== undefined ? Math.max(0, seekTime) : 0
    const target = Math.min(offset + elapsed, endOf(video, original ? candidate.referenceTrim?.end : undefined))
    if (Number.isFinite(target) && video.currentTime !== target) video.currentTime = target
    if (candidate.key === pair.key && seekTime !== undefined) { setTime(elapsed); setPlaying(false) }
    if ((original || candidate.comparisonNote) && candidate.key === pair.key && video.videoWidth && video.videoHeight) setReportedRatio(video.videoWidth / video.videoHeight)
  }

  useEffect(() => {
    const videos = media.current.get(pair.key)
    const reference = videos?.reference
    const result = videos?.result
    const master = result ?? reference
    if (!master) return
    const image = reference ?? result
    if (image?.videoWidth && image.videoHeight) setReportedRatio(image.videoWidth / image.videoHeight)
    const offset = result ? 0 : pair.referenceTrim?.start ?? 0
    let frame = 0
    let lastUpdate = -Infinity
    let disposed = false
    const play = (video: HTMLVideoElement) => {
      void video.play().catch(() => {
        if (!disposed) {
          setPlaying(false)
          setPlaybackNote('Press Play to start preview.')
        }
      })
    }
    const pauseAll = () => { reference?.pause(); result?.pause() }
    const tick = (stamp: number) => {
      if (disposed) return
      const masterEnd = endOf(master, result ? undefined : pair.referenceTrim?.end)
      const elapsed = Math.max(0, master.currentTime - offset)
      const referenceTarget = reference ? Math.min((pair.referenceTrim?.start ?? 0) + elapsed, endOf(reference, pair.referenceTrim?.end)) : 0
      const shouldPlay = active && playing && !document.hidden
      if (shouldPlay && (master.ended || master.currentTime >= masterEnd)) {
        master.currentTime = offset
        if (reference) reference.currentTime = pair.referenceTrim?.start ?? 0
        play(master)
        if (result && reference) play(reference)
      } else if (result && reference && Number.isFinite(referenceTarget)) {
        if (!reference.seeking && Math.abs(reference.currentTime - referenceTarget) > 1 / 30) reference.currentTime = referenceTarget
        const holding = referenceTarget >= endOf(reference, pair.referenceTrim?.end) - 0.01
        if (!shouldPlay || holding) reference.pause()
        else if (reference.paused && reference.readyState >= 2) play(reference)
      }
      if (stamp - lastUpdate >= 100) {
        setTime(elapsed)
        setDuration(Number.isFinite(masterEnd) ? Math.max(0, masterEnd + 0.001 - offset) : 0)
        lastUpdate = stamp
      }
      if (active) frame = requestAnimationFrame(tick)
    }
    if (reference && reference.currentTime < (pair.referenceTrim?.start ?? 0)) reference.currentTime = pair.referenceTrim?.start ?? 0
    if (active && playing && !document.hidden) { play(master); if (result && reference) play(reference) } else pauseAll()
    const visibility = () => {
      if (document.hidden) pauseAll()
      else if (active && playing) { play(master); if (result && reference) play(reference) }
    }
    document.addEventListener('visibilitychange', visibility)
    frame = requestAnimationFrame(tick)
    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', visibility)
      pauseAll()
    }
  }, [active, pair.key, pair.referenceTrim?.start, pair.referenceTrim?.end, playing])

  useEffect(() => {
    if (seekTime === undefined || !Number.isFinite(seekTime)) return
    const value = media.current.get(pair.key)
    const master = value?.result ?? value?.reference
    if (!value || !master || master.readyState < 1) return
    const elapsed = Math.max(0, seekTime)
    if (value.result && Number.isFinite(value.result.duration)) value.result.currentTime = Math.min(elapsed, endOf(value.result))
    if (value.reference) value.reference.currentTime = Math.min((pair.referenceTrim?.start ?? 0) + elapsed, endOf(value.reference, pair.referenceTrim?.end))
    setTime(elapsed)
    setPlaying(false)
  }, [seekTime, pair.key, pair.referenceTrim?.start, pair.referenceTrim?.end])

  useEffect(() => {
    const keep = new Set([pair.key, pendingPair?.key])
    for (const key of media.current.keys()) if (!keep.has(key)) media.current.delete(key)
  }, [pair.key, pendingPair?.key])

  const setFromPointer = (event: PointerEvent<HTMLInputElement>) => {
    const bounds = stage.current?.getBoundingClientRect()
    if (bounds && bounds.width > 0) setPosition(Math.round(Math.max(0, Math.min(100, (event.clientX - bounds.left) / bounds.width * 100))))
  }
  const layers = pendingPair && pendingPair.key !== pair.key ? [pair, pendingPair] : [pair]
  const stageStyle = { '--preview-split': `${position}%`, ...(size ?? {}) } as CSSProperties

  return (
    <div className="preview-comparison" aria-label={pair.comparisonNote ? 'Preview playback' : 'Original and preview comparison'}>
      <div className="preview-comparison-slot" ref={slot}>
        <div className="preview-comparison-stage" ref={stage} style={stageStyle}>
          {layers.map((candidate) => (
            <div key={candidate.key} className="preview-comparison-layer" data-preview-pair={candidate.key} aria-hidden={candidate.key !== pair.key || undefined} style={{ visibility: candidate.key === pair.key ? 'visible' : 'hidden' }}>
              {!candidate.comparisonNote && <video ref={(node) => { elements(candidate.key).reference = node }} src={candidate.referenceUrl} muted playsInline preload="auto" aria-label="Original preview" className="preview-comparison-video"
                onLoadedMetadata={(event) => metadata(event.currentTarget, candidate, true)}
                onLoadedData={() => ready(candidate)} onSeeked={() => ready(candidate)} onError={() => callbacks.current.onError?.(candidate.key, 'Could not load the preview reference.')} />}
              {candidate.resultUrl && <video ref={(node) => { elements(candidate.key).result = node }} src={candidate.resultUrl} muted playsInline preload="auto" aria-label={`${resultLabel} video`} className={`preview-comparison-video${candidate.comparisonNote ? '' : ' preview-comparison-result'}`}
                onLoadedMetadata={(event) => metadata(event.currentTarget, candidate, false)}
                onLoadedData={() => ready(candidate)} onSeeked={() => ready(candidate)} onError={() => callbacks.current.onError?.(candidate.key, 'Could not load the processed preview.')} />}
            </div>
          ))}
          {pair.resultUrl && !pair.comparisonNote && <>
            <div className="preview-comparison-divider" aria-hidden="true"><span>↔</span></div>
            <input type="range" min={0} max={100} value={position} aria-label="Original and preview split" aria-valuetext={`${position}% original, ${100 - position}% ${resultLabel.toLowerCase()}`} className="preview-comparison-wipe"
              onChange={(event) => setPosition(Number(event.target.value))}
              onPointerDown={(event) => {
                if (event.isPrimary === false || (event.pointerType === 'mouse' && event.button !== 0)) return
                event.preventDefault()
                pointer.current = event.pointerId
                event.currentTarget.focus({ preventScroll: true })
                event.currentTarget.setPointerCapture?.(event.pointerId)
                setFromPointer(event)
              }}
              onPointerMove={(event) => { if (event.pointerId === pointer.current) setFromPointer(event) }}
              onPointerUp={() => { pointer.current = null }} onPointerCancel={() => { pointer.current = null }} onLostPointerCapture={() => { pointer.current = null }} />
          </>}
        </div>
      </div>
      <div className="preview-comparison-labels"><span>{pair.comparisonNote ? '' : pair.referenceLabel ?? 'Original'}</span><span>{pair.resultUrl ? resultLabel : ''}</span></div>
      <div className="preview-comparison-transport">
        <button type="button" onClick={() => { setPlaybackNote(''); setPlaying((value) => !value) }} aria-label={playing ? 'Pause preview' : 'Play preview'}>{playing ? <Pause size={14} /> : <Play size={14} />}</button>
        <input type="range" aria-label="Preview position" aria-valuetext={`${formatTime(time)} of ${formatTime(duration)}`} min={0} max={duration || 1} step={0.01} value={Math.min(time, duration || 1)} disabled={!duration} onChange={(event) => seek(Number(event.target.value))} />
        <span>{formatTime(time)} / {formatTime(duration)}</span>
      </div>
      <span className="sr-only" role={playbackNote ? 'status' : undefined}>{playbackNote}</span>
    </div>
  )
}
