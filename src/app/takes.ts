import type { MoshOptions } from '../mosh/datamosh'
import type { MediaInfo } from './mediaInfo'
import { resolveCodecCompression } from '../mosh/codecCompression'
import { describeEffectControl, fromIntensity } from './effectControls'

export interface Take {
  id: number
  url: string
  recipe: Readonly<MoshOptions>
  sourceName: string
  filename: string
  info: MediaInfo | null
  saved: boolean
}

export function snapshotRecipe(options: MoshOptions): Readonly<MoshOptions> {
  return Object.freeze({
    ...options,
    range: options.range ? Object.freeze({ ...options.range }) : undefined,
    trim: options.trim ? Object.freeze({ ...options.trim }) : undefined,
  })
}

export function takeFilename(effect: MoshOptions['effect'], id: number): string {
  return `dmosh-${effect}-take-${id}.mp4`
}

/** Describe the captured recipe, including recipes made before unit controls. */
export function describeTakeParameters(recipe: Readonly<MoshOptions>): string {
  const intensity = recipe.intensity ?? 0.7
  const repeatOff = recipe.effect === 'stutter' && intensity <= 0
  const control = repeatOff ? 'repeat off' : describeEffectControl(recipe.effect, fromIntensity(recipe.effect, intensity))
  const values = control ? [control] : []
  if (recipe.effect === 'stutter' && !repeatOff) {
    const extra = recipe.repeat ?? Math.max(1, Math.round(8 * Math.max(0, Math.min(1, intensity))))
    values.push(`${extra} extra copies per hit`)
  }
  if (recipe.effect !== 'flow') values.push(`codec compression ${resolveCodecCompression(intensity, recipe.compression)}`)
  return values.join(' · ')
}
