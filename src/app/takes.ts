import type { MoshOptions } from '../mosh/datamosh'
import type { MediaInfo } from './mediaInfo'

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
