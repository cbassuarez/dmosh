import { activeBackend } from './backend'
import type { MoshOptions, MoshProgress } from './datamosh'

interface Job {
  run: () => Promise<unknown>
  signal?: AbortSignal
  resolve: (result: unknown) => void
  reject: (error: unknown) => void
  unsubscribe: () => void
}

// The worker has process-wide resources. A cancelled browser preview can stop
// its worker, but retains ownership until its backend and cleanup settle.
// Native/server work may finish instead; queued obsolete work is always removed.
const pending: Job[] = []
let running = false

function abortError(): DOMException {
  return new DOMException('Render cancelled', 'AbortError')
}

function drain(): void {
  if (running) return
  const job = pending.shift()
  if (!job) return
  running = true

  void (async () => {
    try {
      if (job.signal?.aborted) throw abortError()
      const blob = await job.run()
      if (job.signal?.aborted) throw abortError()
      job.resolve(blob)
    } catch (error) {
      job.reject(error)
    } finally {
      job.unsubscribe()
      running = false
      drain()
    }
  })()
}

export function processMoshQueued(
  inputs: File[],
  options: MoshOptions,
  onProgress?: MoshProgress,
  signal?: AbortSignal,
): Promise<Blob> {
  return queueMediaTask(() => activeBackend.process(inputs, options, (ratio, phase) => {
    if (!signal?.aborted) onProgress?.(ratio, phase)
  }, signal), signal)
}

/** Serialize source inspection/tracking extraction with previews and exports. */
export function queueMediaTask<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(abortError())

  return new Promise<T>((resolve, reject) => {
    const job: Job = { run, signal, resolve: result => resolve(result as T), reject, unsubscribe: () => {} }
    const abort = () => {
      const index = pending.indexOf(job)
      if (index !== -1) pending.splice(index, 1)
      // Let callers stop waiting immediately, while drain retains ownership of
      // an active backend until its actual completion.
      reject(abortError())
      job.unsubscribe()
    }
    if (signal) {
      signal.addEventListener('abort', abort, { once: true })
      job.unsubscribe = () => signal.removeEventListener('abort', abort)
    }
    pending.push(job)
    drain()
  })
}
