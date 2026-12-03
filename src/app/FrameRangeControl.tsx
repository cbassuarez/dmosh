import type { FrameInterval } from '../mosh/selection'

export default function FrameRangeControl({ count, value, onChange, disabled }: { count: number; value: FrameInterval; onChange: (value: FrameInterval) => void; disabled?: boolean }) {
  const changeIn = (n: number) => onChange({ ...value, in: Math.max(0, Math.min(value.out - 1, Math.round(n))) })
  const changeOut = (n: number) => onChange({ ...value, out: Math.min(count, Math.max(value.in + 1, Math.round(n))) })
  return <div>
    <div className="grid grid-cols-2 gap-3">
      <label className="text-xs text-neutral-500">In · {value.invert ? 'first excluded frame' : 'first affected frame'}
        <input type="number" aria-label="Effect in frame" min={0} max={value.out - 1} step={1} value={value.in} disabled={disabled} onChange={e => { if (e.target.value !== '' && Number.isFinite(e.target.valueAsNumber)) changeIn(e.target.valueAsNumber) }} className="mt-1 w-full border border-neutral-300 bg-white px-2 py-1.5 font-mono text-sm text-neutral-800" />
      </label>
      <label className="text-xs text-neutral-500">Out · {value.invert ? 'first affected frame after' : 'first unaffected frame'}
        <input type="number" aria-label="Effect out frame" min={value.in + 1} max={count} step={1} value={value.out} disabled={disabled} onChange={e => { if (e.target.value !== '' && Number.isFinite(e.target.valueAsNumber)) changeOut(e.target.valueAsNumber) }} className="mt-1 w-full border border-neutral-300 bg-white px-2 py-1.5 font-mono text-sm text-neutral-800" />
      </label>
    </div>
    <div className="dmosh-dual relative mt-2 h-5">
      <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-neutral-200" />
      <div className="pointer-events-none absolute top-1/2 h-px" style={{ left: `${value.in / count * 100}%`, right: `${100 - value.out / count * 100}%`, background: 'var(--accent)' }} />
      <input type="range" aria-label="Effect in point" min={0} max={count} step={1} value={value.in} disabled={disabled} onChange={e => changeIn(Number(e.target.value))} className="dmosh-range" />
      <input type="range" aria-label="Effect out point" min={0} max={count} step={1} value={value.out} disabled={disabled} onChange={e => changeOut(Number(e.target.value))} className="dmosh-range" />
    </div>
    <p className="mt-1 font-mono text-[11px] leading-relaxed text-neutral-500">Section frames 0–{count - 1}. Out {count} reaches the end.{value.invert ? ' Frames inside this interval stay clean; only frames outside it are affected.' : ' In is included; Out is excluded. Frame 0 seeds the effect and may look unchanged.'}</p>
  </div>
}
