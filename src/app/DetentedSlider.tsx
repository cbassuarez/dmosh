import { useId } from 'react'
import type { MoshEffect } from '../mosh/datamosh'
import { normalizeDetent, type ControlTick } from './effectControls'

interface Props {
  label: string
  value: number
  min: number
  max: number
  step: number
  ticks: readonly ControlTick[]
  valueText: string
  description?: string
  ariaValueText?: string
  disabled?: boolean
  demoEffect?: MoshEffect
  onChange: (value: number) => void
}

export default function DetentedSlider({ label, value, min, max, step, ticks, valueText, description, ariaValueText, disabled, demoEffect, onChange }: Props) {
  const id = useId()
  const current = normalizeDetent(value, min, max, step)
  const percent = (unit: number) => (unit - min) / (max - min) * 100
  const visibleTicks = ticks.filter((tick) => tick.value >= min && tick.value <= max)
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <label htmlFor={id} className="text-neutral-600">{label}</label>
        <output htmlFor={id} className="font-mono tabular-nums text-neutral-800">{valueText}</output>
      </div>
      <div data-effect-demo={demoEffect}>
        <div className="relative mt-1 h-9">
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-[6px] top-1/2 h-px bg-neutral-300" />
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-[6px] top-1/2">
            {visibleTicks.map((tick) => (
              <span key={tick.value} data-detent={tick.value} className={`absolute w-px -translate-y-1/2 ${tick.label ? 'h-2' : 'h-1'}`} style={{ left: `${percent(tick.value)}%`, background: tick.value === current ? 'var(--accent)' : '#a3a3a3' }} />
            ))}
          </div>
          <input id={id} type="range" aria-label={label} aria-valuetext={ariaValueText ?? valueText} aria-describedby={description ? `${id}-description` : undefined}
            min={min} max={max} step={step} value={current} disabled={disabled}
            onChange={(event) => onChange(normalizeDetent(event.currentTarget.valueAsNumber, min, max, step))}
            className="dmosh-range relative block h-9 w-full cursor-pointer appearance-none bg-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-600 disabled:cursor-not-allowed disabled:opacity-40" />
        </div>
        <div aria-hidden="true" className="relative mx-[6px] h-5 font-mono text-sm leading-none text-neutral-500">
          {visibleTicks.filter((tick) => tick.label).map((tick) => (
            <span key={tick.value} className="absolute top-0" style={{ left: `${percent(tick.value)}%`, transform: tick.value === min ? undefined : tick.value === max ? 'translateX(-100%)' : 'translateX(-50%)' }}>{tick.label}</span>
          ))}
        </div>
      </div>
      {description && <p id={`${id}-description`} className="mt-1 text-xs leading-relaxed text-neutral-500">{description}</p>}
    </div>
  )
}
