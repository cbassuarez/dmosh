import { useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { normalizeDetent, type ControlTick, type SliderDemo } from './effectControls'
import './detentedSlider.css'

const LABEL_GAP = 6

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
  demo?: SliderDemo
  onChange: (value: number) => void
}

export default function DetentedSlider({ label, value, min, max, step, ticks, valueText, description, ariaValueText, disabled, demo, onChange }: Props) {
  const id = useId()
  const drag = useRef<{ pointer: number; start: number; index: number; offset: number } | null>(null)
  const current = normalizeDetent(value, min, max, step)
  const percent = (unit: number) => (unit - min) / (max - min) * 100
  const steps = Math.round((max - min) / step)
  const visibleTicks = ticks.filter((tick) => tick.value >= min && tick.value <= max)
  const labelRow = useRef<HTMLDivElement>(null)
  const [hiddenLabels, setHiddenLabels] = useState('')
  const labelKey = visibleTicks.map((tick) => `${tick.value}:${tick.label ?? ''}`).join()

  // Narrow tracks drop labels rather than squeeze them. The ends stay; the rest
  // are admitted farthest-first so whatever survives is evenly spaced. Ticks
  // and the rail never change, only which numbers are printed under them.
  useLayoutEffect(() => {
    const row = labelRow.current
    if (!row) return
    const fit = () => {
      const boxes = [...row.querySelectorAll<HTMLElement>('[data-tick-label]')].map((span) => {
        const b = span.getBoundingClientRect()
        return { value: span.dataset.tickLabel!, left: b.left, right: b.right, mid: (b.left + b.right) / 2 }
      })
      if (boxes.length < 3) return setHiddenLabels('')
      const kept = [boxes[0], boxes[boxes.length - 1]]
      const rest = boxes.slice(1, -1)
      const clear = (a: typeof boxes[number], b: typeof boxes[number]) => a.right + LABEL_GAP <= b.left || b.right + LABEL_GAP <= a.left
      while (rest.length) {
        let best = 0, bestDistance = -1
        rest.forEach((box, index) => {
          const distance = Math.min(...kept.map((k) => Math.abs(k.mid - box.mid)))
          if (distance > bestDistance) { best = index; bestDistance = distance }
        })
        const [box] = rest.splice(best, 1)
        if (kept.every((k) => clear(k, box))) kept.push(box)
      }
      const hidden = boxes.filter((box) => !kept.includes(box)).map((box) => box.value).join()
      setHiddenLabels((current) => current === hidden ? current : hidden)
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(fit)
    observer.observe(row)
    void document.fonts?.ready.then(fit)
    return () => observer.disconnect()
  }, [labelKey])
  const hiddenSet = new Set(hiddenLabels ? hiddenLabels.split(',') : [])

  function geometry(event: PointerEvent<HTMLInputElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    return { x: event.clientX - bounds.left - 6, width: Math.max(1, bounds.width - 12) }
  }
  function scrub(event: PointerEvent<HTMLInputElement>, initial = false) {
    const held = drag.current
    if (!held || held.pointer !== event.pointerId) return
    const { x, width } = geometry(event)
    const position = Math.max(0, Math.min(steps, (x - held.offset) * steps / width))
    // Crossing 55% advances; crossing back below 45% returns. Resting near
    // the midpoint mustn't alternate two adjacent recipes and their previews.
    let next = held.index
    if (initial) next = Math.round(position)
    else if (position >= next + .55) next = Math.floor(position + .45 + 1e-8)
    else if (position <= next - .55) next = Math.ceil(position - .45 - 1e-8)
    if (next !== held.index) {
      held.index = next
      onChange(normalizeDetent(min + step * next, min, max, step))
    }
  }
  function press(event: PointerEvent<HTMLInputElement>) {
    if (disabled || !event.isPrimary || event.button !== 0 || drag.current) return
    event.preventDefault()
    const input = event.currentTarget
    input.focus({ preventScroll: true })
    const { x, width } = geometry(event)
    const thumb = input.parentElement?.querySelector<HTMLElement>('.detent-thumb')
    const thumbBounds = thumb?.getBoundingClientRect()
    const onThumb = thumbBounds ? event.clientX >= thumbBounds.left && event.clientX <= thumbBounds.right : false
    const index = Math.round((current - min) / step)
    drag.current = { pointer: event.pointerId, start: current, index, offset: onThumb ? x - index * width / steps : 0 }
    input.setPointerCapture(event.pointerId)
    if (!onThumb) scrub(event, true)
  }
  function release(event: PointerEvent<HTMLInputElement>, cancel = false) {
    const held = drag.current
    if (!held || held.pointer !== event.pointerId) return
    if (!cancel) scrub(event)
    drag.current = null
    if (cancel && current !== held.start) onChange(held.start)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <label htmlFor={id} className="text-neutral-600">{label}</label>
        <output htmlFor={id} className="font-mono tabular-nums text-neutral-800">{valueText}</output>
      </div>
      <div data-effect-demo={demo}>
        <div className="detent-control relative mt-1 h-9" data-disabled={disabled || undefined}>
          <div aria-hidden="true" className="detent-rail">
            {visibleTicks.map((tick) => (
              <span key={tick.value} data-detent={tick.value} className={`absolute w-px -translate-y-1/2 ${tick.label ? 'h-2' : 'h-1'}`} style={{ left: `${percent(tick.value)}%`, background: tick.value === current ? 'var(--accent)' : '#a3a3a3' }} />
            ))}
            <span className="detent-thumb" style={{ left: `${percent(current)}%` }} />
          </div>
          <input id={id} type="range" aria-label={label} aria-valuetext={ariaValueText ?? valueText} aria-describedby={description ? `${id}-description` : undefined}
            min={min} max={max} step={step} value={current} disabled={disabled}
            onPointerDown={press} onPointerMove={event => scrub(event)} onPointerUp={event => release(event)}
            onPointerCancel={event => release(event, true)} onLostPointerCapture={event => {
              if (drag.current?.pointer === event.pointerId) drag.current = null
            }}
            onChange={(event) => onChange(normalizeDetent(event.currentTarget.valueAsNumber, min, max, step))}
            className="detent-input relative block h-9 w-full cursor-pointer appearance-none bg-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-600 disabled:cursor-not-allowed" />
        </div>
        <div ref={labelRow} aria-hidden="true" className="relative mx-[6px] h-5 font-mono text-sm leading-none text-neutral-500">
          {visibleTicks.filter((tick) => tick.label).map((tick) => (
            <span key={tick.value} data-tick-label={tick.value} className="absolute top-0" style={{ visibility: hiddenSet.has(String(tick.value)) ? 'hidden' : undefined, left: `${percent(tick.value)}%`, transform: tick.value === min ? undefined : tick.value === max ? 'translateX(-100%)' : 'translateX(-50%)' }}>{tick.label}</span>
          ))}
        </div>
      </div>
      {description && <p id={`${id}-description`} className="mt-1 text-xs leading-relaxed text-neutral-500">{description}</p>}
    </div>
  )
}
