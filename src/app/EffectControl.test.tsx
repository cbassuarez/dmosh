// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MoshEffect } from '../mosh/datamosh'
import EffectControl from './EffectControl'
import DetentedSlider from './DetentedSlider'
import { DEFAULT_EFFECT_VALUES, getEffectControl } from './effectControls'

afterEach(cleanup)
const effects: MoshEffect[] = ['bloom', 'bloomBurst', 'stutter', 'shuffle', 'flow', 'transition', 'motionExtraction']

describe('effect unit sliders', () => {
  it.each(effects)('%s exposes native actual-unit bounds, steps and visible detents', (effect) => {
    const change = vi.fn()
    const { container } = render(<EffectControl effect={effect} value={DEFAULT_EFFECT_VALUES[effect]} onChange={change} />)
    const definition = getEffectControl(effect)!
    const slider = screen.getByRole('slider', { name: definition.label }) as HTMLInputElement
    expect(slider.min).toBe(String(definition.min))
    expect(slider.max).toBe(String(definition.max))
    expect(slider.step).toBe(String(definition.step))
    expect(slider.valueAsNumber).toBe(DEFAULT_EFFECT_VALUES[effect])
    expect(slider.getAttribute('aria-valuetext')).toBeTruthy()
    expect(container.querySelectorAll('[data-detent]')).toHaveLength(definition.ticks.length)
    expect(slider.getAttribute('aria-describedby')).toBeTruthy()
    const next = slider.valueAsNumber === definition.min ? definition.max : definition.min
    fireEvent.change(slider, { target: { value: String(next) } })
    expect(change).toHaveBeenCalledWith(next)
  })

  it('shows total repetition and its extra-copy meaning', () => {
    render(<EffectControl effect="bloom" value={4} onChange={vi.fn()} />)
    expect(screen.getByRole('slider', { name: 'Frame repetition' }).getAttribute('aria-valuetext')).toBe('4 total uses of each motion frame')
    expect(screen.getByText('Original + 3 extra copies per motion frame. Extends the clip.')).toBeTruthy()
  })

  it('shows cut-only and end labels for the removal window', () => {
    render(<EffectControl effect="transition" value={0} onChange={vi.fn()} />)
    expect(screen.getByRole('slider', { name: 'Removal window' }).getAttribute('aria-valuetext')).toBe('Cut frame only')
    expect(screen.getByText('Cut')).toBeTruthy()
    expect(screen.getByText('End')).toBeTruthy()
  })

  it('disables native editing while processing', () => {
    render(<EffectControl effect="flow" value={4.3} onChange={vi.fn()} disabled />)
    expect((screen.getByRole('slider', { name: 'Warp limit' }) as HTMLInputElement).disabled).toBe(true)
  })

  it.each(['sort', 'reverse'] as const)('does not render a hidden-amount %s slider', (effect) => {
    const { container } = render(<EffectControl effect={effect} value={0} onChange={vi.fn()} />)
    expect(container.childElementCount).toBe(0)
  })

  it('supports Repeat and Compression with the same native detent primitive', () => {
    render(<DetentedSlider label="Codec compression" value={8} min={4} max={9} step={1} ticks={[4, 5, 6, 7, 8, 9].map((value) => ({ value, label: String(value) }))} valueText="8" onChange={vi.fn()} />)
    const slider = screen.getByRole('slider', { name: 'Codec compression' }) as HTMLInputElement
    expect(slider.step).toBe('1')
    expect(slider.value).toBe('8')
    expect(slider.className).toContain('focus-visible:outline')
  })
})
