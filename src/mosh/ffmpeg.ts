import { FFmpeg } from '@ffmpeg/ffmpeg'
import { toBlobURL } from '@ffmpeg/util'

// The main ffmpeg.wasm instance. We self-host the single-thread core under
// public/ffmpeg so it works offline and under the Pages base path.
interface WorkerState {
  ff: FFmpeg
  loading: Promise<FFmpeg> | null
  terminated: boolean
}
interface JobScope {
  worker: WorkerState | null
  signal?: AbortSignal
  preview: boolean
}
let currentWorker: WorkerState | null = null
let activeJob: JobScope | null = null
let idleEncoder: { ff: FFmpeg; timer: ReturnType<typeof setTimeout> } | undefined
let coreURLs: Promise<{ coreURL: string; wasmURL: string }> | null = null
const coreBase = `${import.meta.env.BASE_URL}ffmpeg`

export type LogHandler = (message: string) => void
const logHandlers = new Set<LogHandler>()

/** Subscribe to ffmpeg's stderr/stdout log lines. Returns an unsubscribe fn. */
export function onFfmpegLog(handler: LogHandler): () => void {
  logHandlers.add(handler)
  return () => logHandlers.delete(handler)
}

function abortError(): DOMException {
  return new DOMException('Preview cancelled', 'AbortError')
}

// Worker termination settles pending FFmpeg commands, but cannot interrupt a
// browser file read. Do not let those reads retain the shared media queue.
export async function waitForRead<T>(read: Promise<T>, signal: AbortSignal): Promise<T> {
  let cancel!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(abortError())
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
  })
  try { return await Promise.race([read, cancelled]) }
  finally { signal.removeEventListener('abort', cancel) }
}

export async function loadCoreURLs(signal?: AbortSignal): Promise<{ coreURL: string; wasmURL: string }> {
  // These two immutable resources can be reused after terminating a worker.
  // Keeping one pair also avoids accumulating new Blob URLs on every edit.
  if (coreURLs) return coreURLs
  const resources = [
    toBlobURL(`${coreBase}/ffmpeg-core.js`, 'text/javascript'),
    toBlobURL(`${coreBase}/ffmpeg-core.wasm`, 'application/wasm'),
  ]
  const ready = Promise.all(resources).then(([coreURL, wasmURL]) => ({ coreURL, wasmURL }))
  coreURLs = signal ? waitForRead(ready, signal) : ready
  try { return await coreURLs } catch (error) {
    // A late resource must not become the cached URL for a retry.
    coreURLs = null
    for (const resource of resources) void resource.then(url => URL.revokeObjectURL(url), () => {})
    throw error
  }
}

/**
 * Own browser FFmpeg work until all its cleanup settles. processQueue provides
 * serialization; a scope never outlives its render. Only previews receive an
 * abort listener. An export, native invocation, or later job cannot be killed
 * by a previous preview's signal.
 */
export async function withFfmpegJob<T>(
  options: { preview?: boolean; signal?: AbortSignal },
  render: () => Promise<T>,
): Promise<T> {
  if (activeJob) throw new Error('A browser render is already running.')
  if (!options.preview) releaseIdleEncoder()
  const scope: JobScope = { worker: null, signal: options.preview ? options.signal : undefined, preview: !!options.preview }
  activeJob = scope
  const abort = () => {
    const worker = scope.worker
    if (activeJob !== scope || !worker || currentWorker !== worker) return
    worker.terminated = true
    currentWorker = null
    // terminate() rejects every pending worker API promise. Subsequent file
    // cleanup rejects immediately and is caught by the renderer's finally.
    worker.ff.terminate()
  }
  scope.signal?.addEventListener('abort', abort, { once: true })
  try {
    if (scope.signal?.aborted) throw abortError()
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await render()
        if (scope.signal?.aborted) throw abortError()
        return result
      } catch (error) {
        // A WASM memory trap leaves the worker unusable for later commands.
        // File cleanup has settled at this point. Retry once in a fresh worker
        // while this job still owns the queue, unless the UI cancelled it.
        if (scope.signal?.aborted || !scope.worker || !/memory access out of bounds/i.test(String(error))) throw error
        abort()
        if (attempt > 0) throw error
      }
    }
  } catch (error) {
    if (scope.signal?.aborted) throw abortError()
    throw error
  } finally {
    scope.signal?.removeEventListener('abort', abort)
    if (activeJob === scope) activeJob = null
  }
}

function releaseIdleEncoder() {
  if (!idleEncoder) return
  clearTimeout(idleEncoder.timer)
  idleEncoder.ff.terminate()
  idleEncoder = undefined
}

/** Lease one additional single-thread core to the active preview. Keep the
 * empty worker warm briefly for slider edits, never across an export. */
export async function withPreviewEncoder<T>(main: FFmpeg, run: (encoder: FFmpeg) => Promise<T>): Promise<T | undefined> {
  const scope = activeJob
  if (!scope?.preview || scope.worker?.ff !== main) return
  const { signal } = scope
  signal?.throwIfAborted()
  const idle = idleEncoder
  if (idle) clearTimeout(idle.timer)
  idleEncoder = undefined
  const ff = idle?.ff ?? new FFmpeg()
  const stop = () => ff.terminate()
  signal?.addEventListener('abort', stop, { once: true })
  try {
    if (!idle) {
      const urls = await loadCoreURLs(signal)
      signal?.throwIfAborted()
      // An optional worker that fails to load must not stall the preview.
      const timer = setTimeout(stop, 4000)
      try { await ff.load(urls) } finally { clearTimeout(timer) }
    }
    const result = await run(ff)
    signal?.throwIfAborted()
    idleEncoder = { ff, timer: setTimeout(releaseIdleEncoder, 10_000) }
    return result
  } catch (error) {
    if (signal?.aborted) throw abortError()
    stop()
    throw error
  } finally { signal?.removeEventListener('abort', stop) }
}

/** Load (once per worker generation) and return the shared FFmpeg instance. */
export async function getFFmpeg(): Promise<FFmpeg> {
  const scope = activeJob
  if (scope?.signal?.aborted) throw abortError()
  if (!currentWorker) currentWorker = { ff: new FFmpeg(), loading: null, terminated: false }
  const worker = currentWorker
  if (scope) scope.worker = worker
  if (!worker.loading) {
    worker.ff.on('log', ({ message }) => {
      if (import.meta.env.DEV) console.debug('[ffmpeg]', message)
      for (const handler of logHandlers) handler(message)
    })
    worker.loading = (async () => {
      const urls = await loadCoreURLs(scope?.signal)
      // Cancellation may arrive while resource URLs are still being fetched.
      // Do not recreate the terminated worker when those fetches complete.
      if (worker.terminated) throw abortError()
      await worker.ff.load(urls)
      if (worker.terminated) throw abortError()
      return worker.ff
    })().catch((error) => {
      if (currentWorker === worker) currentWorker = null
      if (!worker.terminated) {
        worker.terminated = true
        worker.ff.terminate()
      }
      throw error
    })
  }
  const ff = await worker.loading
  if (scope?.signal?.aborted || worker.terminated) throw abortError()
  return ff
}

/** Subscribe around one command, then unsubscribe before starting another. */
export function onFfmpegProgress(
  ff: FFmpeg,
  handler: (ratio: number) => void,
): () => void {
  const listener = ({ progress }: { progress: number }) => {
    handler(Math.max(0, Math.min(1, progress)))
  }
  ff.on('progress', listener)
  return () => ff.off('progress', listener)
}
