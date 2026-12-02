import { formatTime } from './mediaInfo'

interface Props {
  duration: number
  start: number
  end: number
  disabled: boolean
  onChange: (trim: { start: number; end: number }) => void
  onSeek: (seconds: number) => void
}

export default function ClipSection({ duration, start, end, disabled, onChange, onSeek }: Props) {
  const minGap = Math.min(0.1, duration)
  const changeStart = (value: number) => {
    const next = Math.max(0, Math.min(value, end - minGap))
    onChange({ start: next, end })
    onSeek(next)
  }
  const changeEnd = (value: number) => {
    const next = Math.min(duration, Math.max(value, start + minGap))
    onChange({ start, end: next })
    onSeek(Math.max(start, next - 0.1))
  }
  return (
    <div className="mt-3 border-t border-neutral-200 pt-3">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <span className="text-sm text-neutral-700">Section</span>
        <button type="button" disabled={disabled} onClick={() => { onChange({ start: 0, end: duration }); onSeek(0) }} className="text-xs text-neutral-500 underline underline-offset-2 disabled:opacity-40">whole clip</button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-xs text-neutral-500">In · seconds
          <input type="number" aria-label="Section in" min={0} max={Math.max(0, end - minGap)} step={0.01} value={Number(start.toFixed(2))} disabled={disabled} onChange={(e) => { if (e.target.value !== '' && Number.isFinite(e.target.valueAsNumber)) changeStart(e.target.valueAsNumber) }} className="mt-1 w-full border border-neutral-300 bg-white px-2 py-1.5 font-mono text-sm text-neutral-800 disabled:opacity-40" />
        </label>
        <label className="text-xs text-neutral-500">Out · seconds
          <input type="number" aria-label="Section out" min={start + minGap} max={duration} step={0.01} value={Number(end.toFixed(2))} disabled={disabled} onChange={(e) => { if (e.target.value !== '' && Number.isFinite(e.target.valueAsNumber)) changeEnd(e.target.valueAsNumber) }} className="mt-1 w-full border border-neutral-300 bg-white px-2 py-1.5 font-mono text-sm text-neutral-800 disabled:opacity-40" />
        </label>
      </div>
      <div className="dmosh-dual relative mt-2 h-5">
        <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-neutral-200" />
        <div className="pointer-events-none absolute top-1/2 h-px" style={{ left: `${start / duration * 100}%`, right: `${100 - end / duration * 100}%`, background: 'var(--accent)' }} />
        <input type="range" aria-label="Section in point" min={0} max={duration} step={0.01} value={start} disabled={disabled} onChange={(e) => changeStart(Number(e.target.value))} className="dmosh-range" />
        <input type="range" aria-label="Section out point" min={0} max={duration} step={0.01} value={end} disabled={disabled} onChange={(e) => changeEnd(Number(e.target.value))} className="dmosh-range" />
      </div>
      <p className="mt-1 font-mono text-xs text-neutral-500">{formatTime(start)}–{formatTime(end)} · {(end - start).toFixed(2)} s selected</p>
    </div>
  )
}
