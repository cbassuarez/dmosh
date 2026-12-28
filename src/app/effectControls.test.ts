import { describe, expect, it } from 'vitest'
import type { MoshEffect } from '../mosh/datamosh'
import type { AviChunk } from '../mosh/avi'
import { bloom, bloomBurst, shuffle, stutter, transition } from '../mosh/ops'
import { DEFAULT_EFFECT_VALUES, describeEffectControl, effectControlDescription, effectDemoDetent, fromIntensity, getEffectControl, normalizeEffectValue, toIntensity } from './effectControls'

function frame(kind: 'I' | 'P', bytes = 4): AviChunk {
  const data = new Uint8Array(5 + bytes)
  data.set([0, 0, 1, 0xb6, kind === 'I' ? 0 : 0x40])
  return { id: '00dc', data }
}
const effects: MoshEffect[] = ['bloom', 'bloomBurst', 'stutter', 'shuffle', 'flow', 'transition']

describe('effect controls in engine units', () => {
  it('starts each adjustable effect at a gentler setting with an exact demo', () => {
    expect(DEFAULT_EFFECT_VALUES).toMatchObject({ bloom: 2, bloomBurst: 16, stutter: 12, shuffle: 6, flow: 2.8, transition: 25, motionExtraction: 2 })
    for (const effect of [...effects, 'motionExtraction' as const]) {
      const value = DEFAULT_EFFECT_VALUES[effect]
      expect(effectDemoDetent(effect, value)).toBe(value)
      expect(toIntensity(effect, value)).toBeLessThan(toIntensity(effect, fromIntensity(effect))!)
    }
  })

  it('preserves the controls recorded by the previous 70% recipe', () => {
    expect(effects.map(effect => fromIntensity(effect, 0.7))).toEqual([4, 37, 5, 3, 4.3, 70])
  })

  it.each([...effects, 'motionExtraction'] as MoshEffect[])('%s has one real detent per representable unit and roundtrips each one', (effect) => {
    const control = getEffectControl(effect)!
    const intensities = control.ticks.map(({ value }) => toIntensity(effect, value))
    expect(new Set(intensities).size).toBe(control.ticks.length)
    expect(control.ticks).toHaveLength(Math.round((control.max - control.min) / control.step) + 1)
    for (const { value } of control.ticks) {
      const intensity = toIntensity(effect, value)!
      expect(intensity).toBeGreaterThanOrEqual(0)
      expect(intensity).toBeLessThanOrEqual(1)
      expect(fromIntensity(effect, intensity)).toBe(value)
    }
  })

  it('keeps the four-frame fallback for legacy motion recipes and labels useful offsets', () => {
    expect(fromIntensity('motionExtraction')).toBe(4)
    expect(getEffectControl('motionExtraction')?.ticks.filter((tick) => tick.label).map((tick) => tick.value)).toEqual([1, 2, 4, 8, 12])
    expect(describeEffectControl('motionExtraction', 8)).toBe('8-frame offset')
  })

  it('makes each repetition detent produce that many total occurrences of every P-frame', () => {
    const seed = frame('I')
    const predicted = Array.from({ length: 4 }, () => frame('P'))
    for (let uses = 2; uses <= 5; uses++) {
      const result = bloom([seed, ...predicted], toIntensity('bloom', uses))
      expect(result).toHaveLength(1 + predicted.length * uses)
      for (const p of predicted) expect(result.filter((chunk) => chunk === p)).toHaveLength(uses)
      expect(result.filter((chunk) => chunk === seed)).toHaveLength(1)
    }
  })

  it('makes all43 burst detents add exactly the displayed number of copies', () => {
    const strongest = frame('P', 64)
    const source = [frame('I'), frame('P'), strongest, frame('P', 8)]
    const lengths = new Set<number>()
    for (let copies = 8; copies <= 50; copies++) {
      const result = bloomBurst(source, toIntensity('bloomBurst', copies))
      expect(result).toHaveLength(source.length + copies)
      expect(result.filter((chunk) => chunk === strongest)).toHaveLength(copies + 1)
      lengths.add(result.length)
    }
    expect(lengths.size).toBe(43)
  })

  it('repeats at each displayed interval, including16 rather than switching off', () => {
    const seed = frame('I')
    const predicted = Array.from({ length: 32 }, () => frame('P'))
    for (let interval = 1; interval <= 16; interval++) {
      const intensity = toIntensity('stutter', interval)!
      expect(intensity).toBeGreaterThan(0)
      const result = stutter([seed, ...predicted], intensity, 4)
      for (let i = 0; i < predicted.length; i++) {
        expect(result.filter((chunk) => chunk === predicted[i])).toHaveLength(i % interval === 0 ? 5 : 1)
      }
    }
    expect(toIntensity('stutter', 16)).toBe(0.01)
  })

  it('shuffles groups of exactly the displayed size for every group detent', () => {
    const seed = frame('I')
    //840 is divisible by every allowed group size, avoiding partial last groups.
    const predicted = Array.from({ length: 840 }, () => frame('P'))
    const indexOf = new Map(predicted.map((chunk, index) => [chunk, index]))
    const permutations = new Set<string>()
    for (let size = 1; size <= 8; size++) {
      const result = shuffle([seed, ...predicted], toIntensity('shuffle', size), 42)
      expect(result[0]).toBe(seed)
      const indices = result.slice(1).map((chunk) => indexOf.get(chunk)!)
      const groups = Array.from({ length: predicted.length / size }, (_, index) => indices.slice(index * size, (index + 1) * size))
      expect(groups.every((group) => group[0] % size === 0 && group.every((index, offset) => index === group[0] + offset))).toBe(true)
      permutations.add(indices.join(','))
    }
    expect(permutations.size).toBe(8)
  })

  it('represents a B-window percentage and keeps cut-only distinct from off', () => {
    const a = [frame('I')]
    const b = Array.from({ length: 1000 }, (_, index) => frame(index === 0 ? 'I' : 'P'))
    for (let percent = 0; percent <= 100; percent++) {
      const result = transition(a, b, { i: true, p: true }, toIntensity('transition', percent))
      expect(result.length).toBe(a.length + b.length - Math.max(1, percent * 10))
    }
    expect(describeEffectControl('transition', 0)).toContain('cut-only')
    expect(effectControlDescription('transition', 25)).toContain('Keyframe spacing')
  })

  it('acknowledges I-only transition plateaus rather than promising everypercent changes pixels', () => {
    const a = [frame('I')]
    const b = Array.from({ length: 100 }, (_, index) => frame(index % 30 === 0 ? 'I' : 'P'))
    expect(transition(a, b, { i: true, p: false }, toIntensity('transition', 10)))
      .toEqual(transition(a, b, { i: true, p: false }, toIntensity('transition', 20)))
  })

  it('uses per-axis warp caps and does not create an Amount control for sort or reverse', () => {
    expect(toIntensity('flow', 4.3)).toBeCloseTo(0.7)
    expect(effectControlDescription('flow', 4.3)).toContain('4.3% of width horizontally')
    expect(effectControlDescription('flow', 4.3)).toContain('4.3% of height vertically')
    for (const effect of ['sort', 'reverse'] as const) {
      expect(getEffectControl(effect)).toBeNull()
      expect(toIntensity(effect, 100)).toBeUndefined()
      expect(describeEffectControl(effect, 100)).toBe('')
    }
  })

  it('snaps off-detent input and clamps invalid or out-of-range values', () => {
    expect(normalizeEffectValue('bloom', 3.4)).toBe(3)
    expect(normalizeEffectValue('flow', 4.26)).toBe(4.3)
    expect(normalizeEffectValue('flow', 100)).toBe(5.8)
    expect(normalizeEffectValue('bloomBurst', -10)).toBe(8)
    expect(normalizeEffectValue('stutter', Number.NaN)).toBe(DEFAULT_EFFECT_VALUES.stutter)
  })
})
