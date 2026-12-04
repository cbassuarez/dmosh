import motionBlackGraph from '../../crates/dmosh-core/src/mosh/motion_black.ffgraph?raw'
import { FRAME_ORDINAL_FILTER } from './sectionTiming'

export const MOTION_OFFSET = { min: 1, max: 12, default: 4 } as const

export function motionOffsetIntensity(frames: number): number {
  return (frames - MOTION_OFFSET.min) / (MOTION_OFFSET.max - MOTION_OFFSET.min)
}

export function motionOffsetFrames(intensity?: number): number {
  const amount = intensity !== undefined && Number.isFinite(intensity)
    ? Math.max(0, Math.min(1, intensity))
    : motionOffsetIntensity(MOTION_OFFSET.default)
  return MOTION_OFFSET.min + Math.round(amount * (MOTION_OFFSET.max - MOTION_OFFSET.min))
}

/** Compare decoded pictures on the ordinal clock. The caller restores their source PTS. */
export function motionExtractionGraph(preparation: string, offset: number, blackBackground = false): string {
  return [
    `[0:v]${preparation},format=yuv420p,split[motion_current][motion_delay]`,
    // Give the first pictures a reference without dropping or repeating output frames.
    `[motion_delay]loop=loop=${offset}:size=1:start=0,${FRAME_ORDINAL_FILTER}[motion_history]`,
    // Midgray in 8-bit limited-range YUV. Keep both signs of motion and its color.
    `[motion_current][motion_history]blend=c0_expr='126+(A-B)/2':c1_expr='128+(A-B)/2':c2_expr='128+(A-B)/2':shortest=1[${blackBackground ? 'delta' : 'motion'}]`,
    // Near neutral, both sides of the luma difference need light to register
    // against black. Color motion supplies its own light, so its highlights
    // and shadows can retain their original ordering. The matte and gamut
    // limit scale both chroma channels together to keep their hue.
    ...(blackBackground ? [motionBlackGraph.trim()] : []),
  ].join(';')
}
