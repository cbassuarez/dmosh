import type { FrameTimeline } from '../mosh/frameTimeline'
import type { FrameInterval } from '../mosh/selection'
import FrameRangeControl from './FrameRangeControl'
import { formatTime } from './mediaInfo'

interface Props {
  docked?: boolean
  timeline: FrameTimeline
  value: FrameInterval
  disabled: boolean
  trim: boolean
  onChange: (value: FrameInterval) => void
  onTrimChange: (trim: boolean) => void
}

export default function ClipSection({ docked, timeline, value, disabled, trim, onChange, onTrimChange }: Props) {
  const count = timeline.timestamps.length
  const full = value.in === 0 && value.out === count
  const start = timeline.timestamps[value.in]
  const end = timeline.timestamps[value.out] ?? timeline.endTime
  return (
    <div className={docked ? 'section-dock' : 'mt-3 border-t border-neutral-200 pt-3'}>
      <div className="section-heading mb-2 flex items-baseline justify-between gap-2">
        <span className="text-sm text-neutral-700">Section</span>
        <button type="button" disabled={disabled || (full && !value.invert)} onClick={() => onChange({ in: 0, out: count })} className="text-xs text-neutral-500 underline underline-offset-2 disabled:opacity-40">whole clip</button>
      </div>
      <FrameRangeControl count={count} value={value} disabled={disabled} onChange={onChange} />
      <p className="section-summary mt-1 font-mono text-[11px] text-neutral-500">{formatTime(start)}–{formatTime(end)} · {value.out - value.in} of {count} frames</p>
      <div className="section-options mt-2 space-y-1.5 text-xs text-neutral-700">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={!!value.invert} disabled={disabled} onChange={e => onChange({ ...value, invert: e.target.checked })} />
          Invert section
        </label>
        <label className={`flex items-center gap-2 ${full ? 'text-neutral-400' : ''}`}>
          <input type="checkbox" checked={trim && !full} disabled={disabled || full} onChange={e => onTrimChange(e.target.checked)} />
          Trim export to selection
        </label>
      </div>
      {value.invert && <p className="mt-2 text-[11px] leading-relaxed text-neutral-500">{trim ? 'The trimmed selection will be clean.' : 'The effect applies outside the selection.'}</p>}
    </div>
  )
}
