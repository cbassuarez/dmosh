import type { MoshEffect } from '../mosh/datamosh'
import { MOTION_OFFSET, motionOffsetFrames, motionOffsetIntensity } from '../mosh/motionExtraction'

export interface ControlTick { value: number; label?: string }
export type SliderDemo = MoshEffect | 'compression'
export interface EffectControlDefinition {
  label: string
  min: number
  max: number
  step: number
  ticks: readonly ControlTick[]
}

// Starting settings for new edits. Longer repeat intervals and larger
// shuffle groups keep more of the original motion intact.
export const DEFAULT_EFFECT_VALUES: Readonly<Record<MoshEffect, number>> = Object.freeze({
  bloom: 2,
  bloomBurst: 16,
  stutter: 12,
  shuffle: 6,
  flow: 2.8,
  transition: 25,
  motionExtraction: 2,
  sort: 0,
  reverse: 0,
})

function ticks(min: number, max: number, step: number, labelled: readonly number[], format: (value: number) => string = String): ControlTick[] {
  const labels = new Set(labelled)
  return Array.from({ length: Math.round((max - min) / step) + 1 }, (_, index) => {
    const value = Number((min + index * step).toFixed(10))
    return { value, ...(labels.has(value) ? { label: format(value) } : {}) }
  })
}

const definitions: Partial<Record<MoshEffect, EffectControlDefinition>> = {
  bloom: { label: 'Frame repetition', min: 2, max: 5, step: 1, ticks: ticks(2, 5, 1, [2, 3, 4, 5], (value) => `${value}×`) },
  bloomBurst: { label: 'Burst repeats', min: 8, max: 50, step: 1, ticks: ticks(8, 50, 1, [8, 16, 24, 32, 40, 50]) },
  stutter: { label: 'Repeat interval', min: 1, max: 16, step: 1, ticks: ticks(1, 16, 1, [1, 4, 8, 12, 16]) },
  shuffle: { label: 'Shuffle group size', min: 1, max: 8, step: 1, ticks: ticks(1, 8, 1, [1, 2, 3, 4, 5, 6, 7, 8]) },
  flow: { label: 'Warp limit', min: 0.8, max: 5.8, step: 0.1, ticks: ticks(0.8, 5.8, 0.1, [0.8, 1.8, 2.8, 3.8, 4.8, 5.8], (value) => value === 5.8 ? '5.8%' : String(value)) },
  transition: { label: 'Removal window', min: 0, max: 100, step: 1, ticks: ticks(0, 100, 1, [0, 25, 50, 75, 100], (value) => value === 0 ? 'Cut' : value === 100 ? 'End' : `${value}%`) },
  motionExtraction: { label: 'Frame offset', min: MOTION_OFFSET.min, max: MOTION_OFFSET.max, step: 1, ticks: ticks(MOTION_OFFSET.min, MOTION_OFFSET.max, 1, [1, 2, 4, 8, 12]) },
}

export function getEffectControl(effect: MoshEffect): EffectControlDefinition | null {
  return definitions[effect] ?? null
}

/** Hover films are rendered at the slider's labeled ticks. Ties favor the lower value. */
export function effectDemoDetent(effect: MoshEffect, value: number): number | undefined {
  const control = getEffectControl(effect)
  if (!control) return undefined
  const amount = Number.isFinite(value) ? value : DEFAULT_EFFECT_VALUES[effect]
  let nearest: number | undefined
  let distance = Infinity
  for (const tick of control.ticks) {
    if (!tick.label) continue
    const delta = Math.abs(amount - tick.value)
    if (delta + 1e-9 >= distance) continue
    nearest = tick.value
    distance = delta
  }
  return nearest
}

/** Align values with real slider detents without floating-point display noise. */
export function normalizeDetent(value: number, min: number, max: number, step: number): number {
  const finite = Number.isFinite(value) ? value : min
  const clamped = Math.max(min, Math.min(max, finite))
  return Number(Math.max(min, Math.min(max, min + Math.round((clamped - min) / step) * step)).toFixed(10))
}

export function normalizeEffectValue(effect: MoshEffect, value: number): number {
  const definition = getEffectControl(effect)
  if (!definition) return DEFAULT_EFFECT_VALUES[effect]
  return normalizeDetent(Number.isFinite(value) ? value : DEFAULT_EFFECT_VALUES[effect], definition.min, definition.max, definition.step)
}

/** Translate actual units to the existing engine's intensity parameter. */
export function toIntensity(effect: MoshEffect, value: number): number | undefined {
  const unit = normalizeEffectValue(effect, value)
  switch (effect) {
    case 'bloom': return (unit - 2) / 3
    case 'bloomBurst': return (unit - 8) / 42
    // Zero is the engine's off switch. The slowest available repeat interval
    // must remain positive so sixteen really means every sixteenth P-frame.
    case 'stutter': return Math.max(0.01, (16 - unit) / 16)
    case 'shuffle': return (8 - unit) / 7
    case 'flow': return (unit - 0.8) / 5
    case 'transition': return unit / 100
    case 'motionExtraction': return motionOffsetIntensity(unit)
    case 'sort':
    case 'reverse': return undefined
  }
}

/** Recover the representable unit value from an existing render recipe. */
export function fromIntensity(effect: MoshEffect, intensity?: number): number {
  const amount = intensity !== undefined && Number.isFinite(intensity) ? Math.max(0, Math.min(1, intensity)) : 0.7
  switch (effect) {
    case 'bloom': return 2 + Math.round(amount * 3)
    case 'bloomBurst': return Math.round(8 + amount * 42)
    case 'stutter': return Math.max(1, Math.round(16 * (1 - amount)))
    case 'shuffle': return Math.max(1, Math.round(8 - amount * 7))
    case 'flow': return normalizeEffectValue(effect, 0.8 + amount * 5)
    case 'transition': return Math.round(amount * 100)
    case 'motionExtraction': return motionOffsetFrames(intensity)
    case 'sort':
    case 'reverse': return DEFAULT_EFFECT_VALUES[effect]
  }
}

export function effectValueText(effect: MoshEffect, value: number): string {
  const unit = normalizeEffectValue(effect, value)
  switch (effect) {
    case 'bloom': return `${unit}×`
    case 'bloomBurst': return `${unit} extra frames`
    case 'stutter':
    case 'shuffle':
    case 'motionExtraction': return `${unit} ${unit === 1 ? 'frame' : 'frames'}`
    case 'flow': return `${unit.toFixed(1)}% per frame`
    case 'transition': return unit === 0 ? 'Cut only' : `${unit}% of clip B`
    case 'sort':
    case 'reverse': return ''
  }
}

export function effectAriaValueText(effect: MoshEffect, value: number): string {
  const unit = normalizeEffectValue(effect, value)
  switch (effect) {
    case 'bloom': return `${unit} total uses of each motion frame`
    case 'bloomBurst': return `${unit} extra motion frames`
    case 'stutter': return `Every ${unit} motion ${unit === 1 ? 'frame' : 'frames'}`
    case 'shuffle': return `Groups of ${unit} motion ${unit === 1 ? 'frame' : 'frames'}`
    case 'flow': return `${unit.toFixed(1)} percent maximum shift per axis per frame`
    case 'transition': return unit === 0 ? 'Cut frame only' : `${unit} percent of clip B`
    case 'motionExtraction': return `Compare with ${unit} ${unit === 1 ? 'frame' : 'frames'} earlier`
    case 'sort':
    case 'reverse': return ''
  }
}

export function effectControlDescription(effect: MoshEffect, value: number): string {
  const unit = normalizeEffectValue(effect, value)
  switch (effect) {
    case 'bloom': return `Original + ${unit - 1} extra ${unit === 2 ? 'copy' : 'copies'} per motion frame. Extends the clip.`
    case 'bloomBurst': return `Adds ${unit} copies of one motion frame. Extends the clip.`
    case 'stutter': return `${unit === 1 ? 'Repeats each motion frame.' : `One repeat every ${unit} motion frames.`} Extra copies per hit controls the length of each repeat.`
    case 'shuffle': return `Keeps ${unit} motion ${unit === 1 ? 'frame' : 'frames'} together, then shuffles the groups.`
    case 'flow': return `Per-frame cap: ${unit.toFixed(1)}% of width horizontally and ${unit.toFixed(1)}% of height vertically. Raising it allows larger shifts; smaller shifts are not amplified.`
    case 'transition': return 'Window at the start of clip B. Keyframe spacing can make changes stepwise.'
    case 'motionExtraction': return 'A short offset picks out quick changes. A longer offset shows slower movement.'
    case 'sort':
    case 'reverse': return ''
  }
}

/** Compact, unit-bearing description for immutable take metadata. */
export function describeEffectControl(effect: MoshEffect, value: number): string {
  const unit = normalizeEffectValue(effect, value)
  switch (effect) {
    case 'bloom': return `${unit}× frame repetition`
    case 'bloomBurst': return `${unit} extra burst frames`
    case 'stutter': return `repeat every ${unit} motion ${unit === 1 ? 'frame' : 'frames'}`
    case 'shuffle': return `${unit}-frame shuffle groups`
    case 'flow': return `${unit.toFixed(1)}% warp limit`
    case 'transition': return unit === 0 ? 'cut-only removal window' : `${unit}% removal window in clip B`
    case 'motionExtraction': return `${unit}-frame offset`
    case 'sort':
    case 'reverse': return ''
  }
}
