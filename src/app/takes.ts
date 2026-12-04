import type { MoshOptions } from '../mosh/datamosh'
import type { MediaInfo } from './mediaInfo'
import { resolveCodecCompression, usesCodecCompression } from '../mosh/codecCompression'
import { describeEffectControl, fromIntensity } from './effectControls'

export interface Take {
  id: number
  renderKey: string
  url: string
  referenceUrl?: string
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
    frameRange: options.frameRange ? Object.freeze({ ...options.frameRange }) : undefined,
    mask: options.mask ? Object.freeze(options.mask.kind === 'subject'
      ? { ...options.mask, frames: Object.freeze([...options.mask.frames]) as unknown as string[], uncertainFrames: options.mask.uncertainFrames ? Object.freeze([...options.mask.uncertainFrames]) as unknown as number[] : undefined, clearedFrames: options.mask.clearedFrames ? Object.freeze([...options.mask.clearedFrames]) as unknown as number[] : undefined }
      : { ...options.mask, points: Object.freeze(options.mask.points.map(point => Object.freeze({ ...point }))) as unknown as typeof options.mask.points }) : undefined,
  })
}

export function takeFilename(effect: MoshOptions['effect'], id: number): string {
  const effectName = effect === 'motionExtraction' ? 'motion-lens' : effect
  return `dmosh-${effectName}-take-${id}.mp4`
}

/** Describe the captured recipe, including recipes made before unit controls. */
export function describeTakeParameters(recipe: Readonly<MoshOptions>): string {
  const intensity = recipe.intensity ?? 0.7
  const repeatOff = recipe.effect === 'stutter' && intensity <= 0
  const control = repeatOff ? 'repeat off' : describeEffectControl(recipe.effect, fromIntensity(recipe.effect, recipe.intensity))
  const values = control ? [control] : []
  if (recipe.effect === 'stutter' && !repeatOff) {
    const extra = recipe.repeat ?? Math.max(1, Math.round(8 * Math.max(0, Math.min(1, intensity))))
    values.push(`${extra} extra copies per hit`)
  }
  if (usesCodecCompression(recipe.effect)) values.push(`codec compression ${resolveCodecCompression(intensity, recipe.compression)}`)
  if (recipe.effect === 'motionExtraction') values.push(recipe.motionBlackBackground ? 'black background' : 'gray background')
  if (recipe.mask) values.push(`${recipe.mask.invert ? 'inverted ' : ''}${recipe.mask.kind} mask`)
  if (recipe.frameRange) values.push(`${recipe.frameRange.invert ? 'outside' : 'frames'} [${recipe.frameRange.in}, ${recipe.frameRange.out})`)
  return values.join(' · ')
}
