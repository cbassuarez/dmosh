import { describe, expect, it } from 'vitest'
import { effectFilm } from './mobileLayout'

describe('effectFilm', () => {
  it('uses the hover film at the nearest labelled setting, like the desktop sidebar', () => {
    expect(effectFilm('bloom', 4).src).toBe('/examples/effects/detents/bloom-4.mp4')
    expect(effectFilm('bloomBurst', 37).src).toBe('/examples/effects/detents/bloomBurst-40.mp4')
    expect(effectFilm('motionExtraction', 4).caption).toBe('example at 4 frames')
  })
  it('breaks ties toward the lower setting', () => {
    expect(effectFilm('flow', 4.3).src).toBe('/examples/effects/detents/flow-3.8.mp4')
  })
  it('uses the preview film for fixed effects and the black variant for Motion lens', () => {
    expect(effectFilm('sort', 0)).toEqual({ src: '/examples/effects/sort-preview.mp4', caption: 'fixed recipe' })
    expect(effectFilm('motionExtraction', 8, true).src).toBe('/examples/effects/detents/motionExtraction-black-8.mp4')
  })
})
