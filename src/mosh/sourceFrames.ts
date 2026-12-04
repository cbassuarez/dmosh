import { getFFmpeg, withFfmpegJob } from './ffmpeg'
import { queueMediaTask } from './processQueue'
import { execChecked, fitVideoFilter, prepareMoshSource, PREVIEW_MAX_DIMENSION, type ClipTrim } from './mediaPreparation'
import { inspectFrameTimeline, type FrameTimeline } from './frameTimeline'

export interface SourceFrames extends FrameTimeline { frames: Uint8Array[] }

export async function inspectSourceTimeline(file: File, signal?: AbortSignal, onPhase?: (phase: string) => void): Promise<FrameTimeline> {
  return queueMediaTask(() => withFfmpegJob({ preview: true, signal }, async () => {
    onPhase?.('Loading video engine')
    const ff = await getFFmpeg()
    const prepared = await prepareMoshSource(ff, file, PREVIEW_MAX_DIMENSION, undefined, (_, phase) => {
      if (phase === 'Preparing section') onPhase?.('Preparing clip')
      if (phase === 'Preparing SDR section') onPhase?.('Converting HDR to SDR')
    })
    onPhase?.('Reading frame timestamps')
    return inspectFrameTimeline(prepared.file)
  }), signal)
}

/** Small SDR RGB images, one per actual prepared input sample, before effects. */
export async function extractSourceFrames(file: File, trim?: ClipTrim, maxDimension = 384): Promise<SourceFrames> {
  return queueMediaTask(() => withFfmpegJob({}, async () => {
    const ff = await getFFmpeg()
    const prepared = await prepareMoshSource(ff, file, 960, trim)
    const timeline = await inspectFrameTimeline(prepared.file)
    const ratio = Math.min(1, maxDimension / Math.max(timeline.width, timeline.height))
    const width = Math.max(2, Math.floor(timeline.width * ratio / 2) * 2)
    const height = Math.max(2, Math.floor(timeline.height * ratio / 2) * 2)
    try {
      await ff.writeFile('selection-source.mp4', new Uint8Array(await prepared.file.arrayBuffer()))
      await execChecked(ff, ['-i', 'selection-source.mp4', '-map', '0:v:0', '-an', '-vf', fitVideoFilter(maxDimension), '-vsync', '0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'selection.rgb'])
      const bytes = await ff.readFile('selection.rgb') as Uint8Array
      const size = width * height * 3
      if (bytes.length !== size * timeline.timestamps.length) throw new Error('Decoded frames do not match the source timestamp map.')
      return { ...timeline, width, height, frames: timeline.timestamps.map((_, index) => bytes.slice(index * size, (index + 1) * size)) }
    } finally {
      for (const name of ['selection-source.mp4', 'selection.rgb']) try { await ff.deleteFile(name) } catch { /* Failed jobs can omit files. */ }
    }
  }))
}
