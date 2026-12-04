import { describe, expect, it } from 'vitest'
import { describeTakeParameters, snapshotRecipe, takeFilename } from './takes'

describe('rendered parameter readback', () => {
  it('reports legacy shuffle groups and its original compression without rewriting the recipe', () => {
    const recipe = snapshotRecipe({ effect: 'shuffle', intensity: 0.35 })
    const text = describeTakeParameters(recipe)
    expect(text).toContain('6')
    expect(text).toContain('codec compression 6')
    expect(recipe.intensity).toBe(0.35)
    expect(recipe.compression).toBeUndefined()
  })

  it('keeps a legacy zero-amount interval repeat off', () => {
    expect(describeTakeParameters({ effect: 'stutter', intensity: 0 })).toBe('repeat off · codec compression 4')
  })

  it('reports the derived repeat count when an older recipe omitted it', () => {
    expect(describeTakeParameters({ effect: 'stutter', intensity: 0.7 })).toContain('6 extra copies per hit')
    expect(describeTakeParameters({ effect: 'stutter', intensity: 0.7, repeat: 4 })).toContain('4 extra copies per hit')
  })

  it('shows explicit compression on effects without a repetition control', () => {
    expect(describeTakeParameters({ effect: 'sort', intensity: 0, compression: 8 })).toBe('codec compression 8')
  })

  it('uses the Motion lens name for downloads', () => {
    expect(takeFilename('motionExtraction', 2)).toBe('dmosh-motion-lens-take-2.mp4')
  })
})
