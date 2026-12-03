import { describe, expect, it } from 'vitest'
import { normalizeCodecCompression, resolveCodecCompression } from './codecCompression'

describe('explicit codec compression bounds', () => {
  it.each([[3, 4], [4, 4], [6.49, 6], [6.5, 7], [8, 8], [9, 9], [12, 9]])('snaps %s to the supported integer %s', (input, expected) => {
    expect(normalizeCodecCompression(input)).toBe(expected)
  })

  it.each([NaN, Infinity, -Infinity])('uses the stable default8 for non-finite explicit input %s', (input) => {
    expect(normalizeCodecCompression(input)).toBe(8)
  })

  it('resolves legacy recipe compression while keeping an explicit setting independent of amount', () => {
    expect([0, 0.7, 1].map((amount) => resolveCodecCompression(amount))).toEqual([4, 8, 9])
    expect([0, 0.7, 1].map((amount) => resolveCodecCompression(amount, 8))).toEqual([8, 8, 8])
  })
})
