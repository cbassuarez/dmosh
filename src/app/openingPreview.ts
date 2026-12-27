import type { MediaInfo } from './mediaInfo'
import type { FrameTimeline } from '../mosh/frameTimeline'
import { cachePreviewSource, MAX_BACKGROUND_BYTES, type ClipTrim, type PreparedSource } from '../mosh/mediaPreparation'
import { waitForRead } from '../mosh/ffmpeg'
import { inspectSourceTimeline } from '../mosh/sourceFrames'

// Limit additional work to long or expensive clips. This estimate is used
// only to budget the opening. Frame selection still uses measured timestamps.
export function openingWindow(info: MediaInfo | null) {
  if (!info || !info.fps || info.duration < 12) return
  const frames = info.duration * info.fps
  if (frames < 900 && frames * info.width * info.height < 1_000_000_000) return
  return { start: 0, end: Math.min(2, Math.max(0.75, 48 / info.fps)) }
}

export type PreparationUpdate =
  | { phase: string; progress?: number }
  | { opening: PreparedSource }
  | { fallback: true }
  | { timeline: FrameTimeline; source: PreparedSource }
  | { error: string; name: string }

// The native encoder can serve both jobs concurrently. On the FFmpeg path
// give the short render priority before starting a second WASM decoder.
export function openingPlan(trim: ClipTrim, ready: () => void) {
  let finish!: () => void
  const settled = new Promise<void>(resolve => { finish = resolve })
  return { trim, ready, settled, finish }
}

// Running inspection in its own worker keeps effect edits on the opening
// responsive. Only a successful result is admitted to the normal preview cache.
export async function inspectInBackground(file: File, signal: AbortSignal, onPhase: (phase: string, progress?: number) => void,
  plan?: ReturnType<typeof openingPlan>): Promise<FrameTimeline> {
  signal.throwIfAborted()
  let released = false
  const foreground = async () => {
    signal.throwIfAborted()
    if (plan) {
      if (!released) plan.ready()
      await waitForRead(plan.settled, signal)
      signal.throwIfAborted()
    }
    return inspectSourceTimeline(file, signal, onPhase)
  }
  // Above the native proxy limit, reuse the opening's FFmpeg heap instead
  // of holding a second copy of the original in a separate WASM worker.
  if (file.size > MAX_BACKGROUND_BYTES) return foreground()
  let worker: Worker
  try {
    worker = new Worker(new URL('./prepareClip.worker.ts', import.meta.url), { type: 'module' })
  } catch { return foreground() }
  return new Promise<FrameTimeline>((resolve, reject) => {
    let idle: ReturnType<typeof setTimeout>
    const release = (source?: PreparedSource) => {
      if (!plan || released || signal.aborted) return
      released = true
      clearTimeout(deadline)
      if (source) cachePreviewSource(file, source, plan.trim)
      plan.ready()
    }
    // Never delay the established opening render on a slow native codec.
    const deadline = plan ? setTimeout(release, 2600) : undefined
    const stop = () => {
      clearTimeout(idle)
      clearTimeout(deadline)
      worker.onmessage = worker.onerror = worker.onmessageerror = null
      signal.removeEventListener('abort', cancel)
      document.removeEventListener('visibilitychange', activity)
      worker.terminate()
    }
    const unavailable = () => {
      stop()
      resolve(foreground())
    }
    const failed = () => {
      stop()
      reject(new DOMException('Video preparation stopped responding.', 'SourceStalledError'))
    }
    // Also catch an outer worker that fails to start or stops posting entirely.
    const activity = () => {
      clearTimeout(idle)
      if (!document.hidden) idle = setTimeout(failed, 125_000)
    }
    const cancel = () => { stop(); reject(signal.reason) }
    signal.addEventListener('abort', cancel, { once: true })
    document.addEventListener('visibilitychange', activity)
    activity()
    worker.onmessage = ({ data }: MessageEvent<PreparationUpdate>) => {
      if (signal.aborted) return
      activity()
      if ('phase' in data) return onPhase(data.phase, data.progress)
      if ('opening' in data) return release(data.opening)
      if ('fallback' in data) {
        release()
        void plan?.settled.then(() => {
          if (signal.aborted || !worker.onmessage) return
          try { worker.postMessage('resume') } catch { unavailable() }
        })
        return
      }
      stop()
      if ('error' in data) return reject(new DOMException(data.error, data.name))
      cachePreviewSource(file, data.source)
      resolve(data.timeline)
    }
    worker.onerror = worker.onmessageerror = unavailable
    try { worker.postMessage({ file, end: plan?.trim.end }) } catch { unavailable() }
  })
}
