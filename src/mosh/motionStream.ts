import { frameType, parseAvi } from './avi'
import { CODEC_COMPRESSION } from './codecCompression'
import { loadCoreURLs } from './ffmpeg'
import type { FrameTimeline } from './frameTimeline'
import { fitVideoFilter, PREVIEW_MAX_DIMENSION } from './mediaPreparation'
import { FRAME_ORDINAL_ARGS, FRAME_ORDINAL_FILTER } from './sectionTiming'
import { aviVideoLayout } from './selectionComposite'
import { storeTranscode, transcodeKey } from './transcodeCache'

export const MOTION_GOP = 9999

// Coarse residuals let duplicated motion vectors dominate. Keep one recipe
// for streamed input and the ordinary full-file conversion.
export function motionArgs(filter: string, gop: number, qscale: number) {
  return ['-vf', filter, '-c:v', 'mpeg4', '-vtag', 'xvid', '-qscale:v', String(qscale), '-g', String(gop), '-bf', '0']
}

const qscale = CODEC_COMPRESSION.default
const FIRST_FRAME_WAIT_MS = 750
const FRAME_IDLE_MS = 2_000
const MAX_TAIL_MS = 15_000

export function cacheMotionStream(file: File, timeline: FrameTimeline, bytes: Uint8Array) {
  const parsed = parseAvi(bytes)
  const layout = aviVideoLayout(parsed.head)
  parsed.chunks = parsed.chunks.filter(frame => frame.data.length > 0)
  if (layout.width !== timeline.width || layout.height !== timeline.height || layout.rate !== '25/1' ||
      parsed.chunks.length !== timeline.timestamps.length || !parsed.chunks.length ||
      parsed.chunks.some(({ data }, index) => {
        const type = frameType(data)
        return type !== 'I' && (!index || type !== 'P')
      })) return
  const filter = fitVideoFilter(PREVIEW_MAX_DIMENSION)
  const key = transcodeKey(file, 'effect', filter, MOTION_GOP, qscale, true, null, false)
  storeTranscode(key, parsed)
}

// Wait for the opening preview before loading a second core from the same
// blob URLs. Speculative conversion can fail without losing the prepared MP4.
export function startMotionStream(opening: Promise<void>) {
  let worker: Worker | undefined
  let stopped = false
  let lastFrame = 0
  let idle: ReturnType<typeof setTimeout> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  let complete!: (data?: Uint8Array) => void
  const result = new Promise<Uint8Array | undefined>(resolve => { complete = resolve })
  function stop(bytes?: Uint8Array) {
    if (stopped) return
    stopped = true
    clearTimeout(idle)
    clearTimeout(deadline)
    worker?.terminate()
    worker = undefined
    complete(bytes)
  }
  function watchProgress() {
    clearTimeout(idle)
    idle = setTimeout(() => stop(), lastFrame ? FRAME_IDLE_MS : FIRST_FRAME_WAIT_MS)
  }
  const ready = opening.then(async () => {
    if (stopped) return
    const urls = await loadCoreURLs()
    if (stopped) return
    worker = new Worker(new URL('./motionStream.worker.ts', import.meta.url), { type: 'module' })
    worker.onerror = worker.onmessageerror = () => stop()
    worker.onmessage = ({ data }: MessageEvent<Uint8Array | { frame: number } | null>) => {
      if (stopped) return
      if (data === null || data instanceof Uint8Array) return stop(data ?? undefined)
      if (Number.isSafeInteger(data.frame) && data.frame > lastFrame) {
        lastFrame = data.frame
        if (deadline !== undefined) watchProgress()
      }
    }
    const filter = fitVideoFilter(PREVIEW_MAX_DIMENSION)
    worker.postMessage({ ...urls, args: ['-an', ...FRAME_ORDINAL_ARGS, ...motionArgs(`${filter},${FRAME_ORDINAL_FILTER}`, MOTION_GOP, qscale)] })
  }).catch(() => stop())
  function push(fragment: Uint8Array | null) {
    if (!stopped) void ready.then(() => worker?.postMessage(fragment, fragment ? [fragment.buffer] : [])).catch(() => stop())
  }
  return {
    push, stop,
    finish() {
      // A fast proxy may finish seconds ahead of MPEG-4 encoding. Allow
      // advancing workers to catch up, but never wait for worker startup.
      if (!worker) stop()
      else if (deadline === undefined) {
        push(null)
        deadline = setTimeout(() => stop(), MAX_TAIL_MS)
        watchProgress()
      }
      return result
    },
  }
}
