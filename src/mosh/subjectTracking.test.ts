import { describe, expect, it } from 'vitest'
import { encodeSubjectMask, observeSubjectMask, prepareSubjectPixels, subjectMaskBytes, uncertainReappearance } from './subjectTracking'

describe('subject tracking frame conversion', () => {
  it('resizes source RGB with bilinear samples into normalized channel-first pixels', () => {
    const pixels = prepareSubjectPixels(Uint8Array.from([255, 0, 0, 0, 0, 255]), 2, 1, 1, [0, 0, 0], [1, 1, 1])
    expect(Array.from(pixels)).toEqual([0.5, 0, 0.5])
  })

  it('maps a square model mask back to the rectangular source grid', () => {
    expect(Array.from(subjectMaskBytes(Float32Array.from([2, -2, 2, -2]), 2, 4, 2, true))).toEqual([255, 255, 0, 0, 255, 255, 0, 0])
  })

  it('produces an empty frame when the model reports the object absent', () => {
    expect(Array.from(subjectMaskBytes(new Float32Array(4).fill(10), 2, 3, 2, false))).toEqual([0, 0, 0, 0, 0, 0])
  })

  it('preserves each raw grayscale byte without turning the mask into an image file', () => {
    const bytes = Uint8Array.from([0, 255, 127, 1, 254])
    expect(Array.from(atob(encodeSubjectMask(bytes)), c => c.charCodeAt(0))).toEqual(Array.from(bytes))
  })

  it('withholds a tiny displaced candidate after absence, while allowing nearby partial reappearance', () => {
    const last = { area: 1000, x: 0.3, y: 0.5 }
    expect(uncertainReappearance({ area: 100, x: 0.8, y: 0.6 }, last, true)).toBe(true)
    expect(uncertainReappearance({ area: 100, x: 0.31, y: 0.51 }, last, true)).toBe(false)
    expect(uncertainReappearance({ area: 800, x: 0.5, y: 0.6 }, last, true)).toBe(false)
    expect(uncertainReappearance({ area: 100, x: 0.8, y: 0.6 }, last, false)).toBe(false)
    expect(observeSubjectMask(Uint8Array.from([255, 0, 255, 0]), 2, 2)).toEqual({ area: 2, x: 0.25, y: 0.5 })
  })
})
