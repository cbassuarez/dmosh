import { describe, expect, it } from 'vitest'
import { frameIsAffected, rasterizeMask, transformFrameRuns, validateFrameInterval, validateMask } from './selection'
import { outputGate } from './selectionComposite'

describe('selection contracts', () => {
  it('supports first/last and single-frame half-open boundaries without a percentage gap', () => {
    expect([0, 1, 2].map(n => frameIsAffected(n, { in: 0, out: 1 }))).toEqual([true, false, false])
    expect([0, 1, 2].map(n => frameIsAffected(n, { in: 2, out: 3 }))).toEqual([false, false, true])
    expect([0, 1, 2].map(n => frameIsAffected(n, { in: 1, out: 2, invert: true }))).toEqual([true, false, true])
    expect([0, 1, 2].every(n => frameIsAffected(n))).toBe(true)
  })
  it('rejects invalid programmatic intervals rather than rounding or silently ignoring them', () => {
    for (const range of [{ in: 0, out: 0 }, { in: -1, out: 2 }, { in: 0.5, out: 2 }, { in: 1, out: 4 }, { in: NaN, out: 2 }]) expect(() => validateFrameInterval(range, 3)).toThrow()
  })
  it('keeps input-frame identity through repetition and applies inversion to two separate runs', () => {
    const source = ['a', 'b', 'c', 'd']
    const repeat = (run: string[]) => run.flatMap(v => [v, v])
    expect(transformFrameRuns(source, { in: 1, out: 2 }, repeat)).toEqual(['a', 'b', 'b', 'c', 'd'])
    expect(transformFrameRuns(source, { in: 1, out: 3, invert: true }, repeat)).toEqual(['a', 'a', 'b', 'c', 'd', 'd'])
    expect(transformFrameRuns(source, undefined, repeat)).toEqual(['a', 'a', 'b', 'b', 'c', 'c', 'd', 'd'])
  })
  it('builds output gates from provenance after a duration-changing transform', () => {
    expect(outputGate([0, 1, 1, 1, 2, 3], { in: 1, out: 2 })).toBe('between(n,1,3)')
    expect(outputGate([0, 0, 1, 2, 3, 3], { in: 1, out: 3, invert: true })).toBe('between(n,0,1)+between(n,4,5)')
  })
  it('empty/full masks produce exact clean/full alpha and inversion complements either', () => {
    const full = { kind: 'rectangle' as const, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }
    const empty = { kind: 'polygon' as const, points: [] }
    expect([...rasterizeMask(full, 4, 3, 0)]).toEqual(Array(12).fill(255))
    expect([...rasterizeMask({ ...full, invert: true }, 4, 3, 0)]).toEqual(Array(12).fill(0))
    expect([...rasterizeMask(empty, 4, 3, 0)]).toEqual(Array(12).fill(0))
    expect([...rasterizeMask({ ...empty, invert: true }, 4, 3, 0)]).toEqual(Array(12).fill(255))
  })
  it('rasterizes source coordinates consistently across display size and portrait orientation', () => {
    const mask = { kind: 'rectangle' as const, points: [{ x: 0, y: 0 }, { x: 0.5, y: 1 }] }
    for (const [width, height] of [[4, 8], [8, 4], [80, 40]]) {
      const pixels = rasterizeMask(mask, width, height, 0)
      for (let y = 0; y < height; y++) expect([...pixels.slice(y * width, (y + 1) * width)]).toEqual([...Array(width / 2).fill(255), ...Array(width / 2).fill(0)])
    }
  })
  it('selects only the requested tracked frame, including empty off-screen masks', () => {
    const mask = { kind: 'subject' as const, width: 2, height: 1, frames: [btoa(String.fromCharCode(255, 0)), btoa(String.fromCharCode(0, 255)), btoa(String.fromCharCode(0, 0))] }
    expect([...rasterizeMask(mask, 2, 1, 0)]).toEqual([255, 0])
    expect([...rasterizeMask(mask, 2, 1, 1)]).toEqual([0, 255])
    expect([...rasterizeMask(mask, 2, 1, 2)]).toEqual([0, 0])
    expect(() => validateMask(mask, 2)).toThrow(/match/)
    expect(() => rasterizeMask(mask, 2, 1, 3)).toThrow(/missing/)
    expect([...rasterizeMask({ ...mask, invert: true, uncertainFrames: [0] }, 2, 1, 0)]).toEqual([0, 0])
    expect([...rasterizeMask({ ...mask, invert: true, clearedFrames: [1] }, 2, 1, 1)]).toEqual([0, 0])
  })
})
