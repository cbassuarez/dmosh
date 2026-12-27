import { getFFmpeg, onFfmpegLog, waitForRead, withFfmpegJob } from './ffmpeg'
import { queueMediaTask } from './processQueue'
import { execChecked, fitVideoFilter, prepareMoshSource, PREVIEW_MAX_DIMENSION, type ClipTrim, type PreparedSource } from './mediaPreparation'
import { inspectFrameTimeline, type FrameTimeline } from './frameTimeline'

export interface SourceFrames extends FrameTimeline { frames: Uint8Array[] }

// Allow a cold download of the WASM engine. Once it is ready, bound inactivity
// rather than clip length. Background tabs can suspend workers and timers.
const ENGINE_WAIT_MS = 120_000
const SOURCE_IDLE_MS = 30_000

export async function inspectSourceTimeline(
  file: File, signal?: AbortSignal, onPhase?: (phase: string, progress?: number) => void,
  onPrepared?: (source: PreparedSource) => void,
): Promise<FrameTimeline> {
  return queueMediaTask(async () => {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    let timeout: ReturnType<typeof setTimeout> | undefined
    let limit = ENGINE_WAIT_MS
    let stalled = false
    const visible = () => typeof document === 'undefined' || !document.hidden
    const activity = () => {
      clearTimeout(timeout)
      if (controller.signal.aborted || !visible()) return
      timeout = setTimeout(() => {
        if (!visible()) return
        stalled = true
        cancel()
      }, limit)
    }
    signal?.addEventListener('abort', cancel, { once: true })
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', activity)
    try {
      return await withFfmpegJob({ preview: true, signal: controller.signal }, async () => {
        limit = ENGINE_WAIT_MS
        activity()
        onPhase?.('Loading video engine')
        const ff = await getFFmpeg()
        limit = SOURCE_IDLE_MS
        activity()

        // A stream with unknown duration can still advance. Repeated worker
        // messages for a frozen frame must not keep a stalled job alive.
        let frame = 0, time = 0, progress = 0
        const off = onFfmpegLog(line => {
          const count = Number(/^\s*frame=\s*(\d+)/.exec(line)?.[1])
          if (count > frame) { frame = count; activity() }
        })
        const onTime = (event: { time: number }) => {
          if (event.time > time) { time = event.time; activity() }
        }
        ff.on('progress', onTime)
        try {
          const prepared = await prepareMoshSource(ff, file, PREVIEW_MAX_DIMENSION, undefined, (ratio, phase) => {
            if (controller.signal.aborted || phase === 'Using prepared section') return
            if (Number.isFinite(ratio) && ratio > progress) { progress = ratio; activity() }
            const label = phase === 'Preparing SDR section' ? 'Converting HDR to SDR' : 'Preparing clip'
            onPhase?.(label, progress > 0 && progress < 1 ? progress : undefined)
          }, true, { signal: controller.signal, activity })
          activity()
          onPhase?.('Reading frame timestamps')
          const timeline = await waitForRead(inspectFrameTimeline(prepared.file), controller.signal)
          if (!controller.signal.aborted) onPrepared?.(prepared)
          return timeline
        } finally {
          ff.off('progress', onTime)
          off()
        }
      })
    } catch (error) {
      if (stalled) throw new DOMException('Video preparation stopped responding.', 'SourceStalledError')
      throw error
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', cancel)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', activity)
    }
  }, signal)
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
