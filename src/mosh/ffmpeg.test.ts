import { beforeEach, describe, expect, it, vi } from 'vitest'

interface TestWorker {
  load: ReturnType<typeof vi.fn>
  exec: ReturnType<typeof vi.fn>
  deleteFile: ReturnType<typeof vi.fn>
  terminate: ReturnType<typeof vi.fn>
  finish: (code?: number) => void
}
const mocks = vi.hoisted(() => ({ workers: [] as TestWorker[], load: vi.fn(), urls: vi.fn() }))
vi.mock('@ffmpeg/util', () => ({ toBlobURL: mocks.urls }))
vi.mock('@ffmpeg/ffmpeg', () => ({ FFmpeg: class {
  private terminated = false
  private pending = new Set<{ resolve: (code: number) => void; reject: (error: Error) => void }>()
  on = vi.fn()
  off = vi.fn()
  load = vi.fn(async () => { await mocks.load(); if (this.terminated) throw new Error('terminated') })
  exec = vi.fn(() => {
    if (this.terminated) return Promise.reject(new Error('not loaded'))
    return new Promise<number>((resolve, reject) => { this.pending.add({ resolve, reject }) })
  })
  deleteFile = vi.fn(async () => { if (this.terminated) throw new Error('not loaded') })
  terminate = vi.fn(() => {
    this.terminated = true
    for (const pending of this.pending) pending.reject(new Error('terminated'))
    this.pending.clear()
  })
  finish = (code = 0) => { for (const pending of this.pending) pending.resolve(code); this.pending.clear() }
  constructor() { mocks.workers.push(this) }
} }))

beforeEach(() => {
  vi.resetModules()
  mocks.workers.length = 0
  mocks.load.mockReset().mockResolvedValue(undefined)
  mocks.urls.mockReset().mockImplementation(async (url: string) => `blob:${url}`)
})

async function waitForCommand(workerIndex = 0) {
  await vi.waitFor(() => expect(mocks.workers[workerIndex]?.exec).toHaveBeenCalledOnce())
  return mocks.workers[workerIndex]
}

describe('FFmpeg job ownership', () => {
  it('reuses an idle preview encoder across edits, then releases it before export', async () => {
    const { getFFmpeg, withFfmpegJob, withPreviewEncoder } = await import('./ffmpeg')
    const use = vi.fn(async () => 'encoded')
    const encode = async () => withPreviewEncoder(await getFFmpeg(), use)
    const old = new AbortController()
    await withFfmpegJob({ preview: true, signal: old.signal }, encode)
    old.abort()
    expect(await withFfmpegJob({ preview: true }, encode)).toBe('encoded')
    expect(mocks.workers).toHaveLength(2)
    const [main, helper] = mocks.workers
    expect(helper.load).toHaveBeenCalledOnce()
    expect(mocks.urls).toHaveBeenCalledTimes(2)
    expect(helper.terminate).not.toHaveBeenCalled()
    expect(await withFfmpegJob({}, encode)).toBeUndefined()
    expect(helper.terminate).toHaveBeenCalledOnce()
    expect(main.terminate).not.toHaveBeenCalled()
    expect(use).toHaveBeenCalledTimes(2)
  })

  it('cancels both preview workers and leaves neither available to a later export', async () => {
    const { getFFmpeg, withFfmpegJob, withPreviewEncoder } = await import('./ffmpeg')
    const controller = new AbortController()
    const preview = withFfmpegJob({ preview: true, signal: controller.signal }, async () => {
      const main = await getFFmpeg()
      return withPreviewEncoder(main, helper => Promise.all([main.exec([]), helper.exec([])]))
    })
    const rejected = expect(preview).rejects.toMatchObject({ name: 'AbortError' })
    await waitForCommand(1)
    controller.abort()
    await rejected
    for (const ff of mocks.workers) expect(ff.terminate).toHaveBeenCalledOnce()
    await withFfmpegJob({}, getFFmpeg)
    expect(mocks.workers).toHaveLength(3)
  })

  it('replaces only the failed encoder and expires the spare after ten idle seconds', async () => {
    vi.useFakeTimers()
    try {
      const { getFFmpeg, withFfmpegJob, withPreviewEncoder } = await import('./ffmpeg')
      const encode = (run: () => Promise<string>) => withFfmpegJob({ preview: true }, async () => withPreviewEncoder(await getFFmpeg(), run))
      await expect(encode(async () => { throw new Error('terminated') })).rejects.toThrow('terminated')
      await expect(encode(async () => 'ok')).resolves.toBe('ok')
      expect(mocks.workers).toHaveLength(3)
      const [main, failed, fresh] = mocks.workers
      expect(failed.terminate).toHaveBeenCalledOnce()
      expect(fresh.terminate).not.toHaveBeenCalled()
      vi.advanceTimersByTime(10_000)
      expect(fresh.terminate).toHaveBeenCalledOnce()
      expect(main.terminate).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('retries a WASM memory trap with a fresh worker before returning the render', async () => {
    const { getFFmpeg, withFfmpegJob } = await import('./ffmpeg')
    let first = true
    const result = await withFfmpegJob({}, async () => {
      await getFFmpeg()
      if (!first) return 'rendered'
      first = false
      throw new Error('RuntimeError: memory access out of bounds')
    })
    expect(result).toBe('rendered')
    expect(mocks.workers).toHaveLength(2)
    expect(mocks.workers[0].terminate).toHaveBeenCalledOnce()
    expect(mocks.workers[1].terminate).not.toHaveBeenCalled()
  })

  it('terminates an active preview, settles terminated file cleanup and loads a fresh worker for export', async () => {
    const { getFFmpeg, withFfmpegJob } = await import('./ffmpeg')
    const controller = new AbortController()
    let cleaned = false
    const preview = withFfmpegJob({ preview: true, signal: controller.signal }, async () => {
      const ff = await getFFmpeg()
      try { await ff.exec(['preview']) } finally {
        try { await ff.deleteFile('temporary-input') } catch { /* Worker FS is gone. */ }
        cleaned = true
      }
    })
    const rejected = expect(preview).rejects.toMatchObject({ name: 'AbortError' })
    const old = await waitForCommand()
    controller.abort()
    await rejected
    expect(old.terminate).toHaveBeenCalledOnce()
    expect(old.deleteFile).toHaveBeenCalledOnce()
    expect(cleaned).toBe(true)

    const exported = withFfmpegJob({ preview: false }, async () => {
      const ff = await getFFmpeg()
      await ff.exec(['export'])
      return 'finished'
    })
    const fresh = await waitForCommand(1)
    expect(fresh).not.toBe(old)
    fresh.finish()
    await expect(exported).resolves.toBe('finished')
    expect(mocks.urls).toHaveBeenCalledTimes(2)
  })

  it('never terminates an export even if a caller supplies an abort signal', async () => {
    const { getFFmpeg, withFfmpegJob } = await import('./ffmpeg')
    const controller = new AbortController()
    const exported = withFfmpegJob({ preview: false, signal: controller.signal }, async () => {
      const ff = await getFFmpeg()
      await ff.exec(['export'])
      return 'finished'
    })
    const worker = await waitForCommand()
    controller.abort()
    expect(worker.terminate).not.toHaveBeenCalled()
    worker.finish()
    await expect(exported).resolves.toBe('finished')
  })

  it('removes the old preview listener before a later export reuses the worker', async () => {
    const { getFFmpeg, withFfmpegJob } = await import('./ffmpeg')
    const controller = new AbortController()
    await withFfmpegJob({ preview: true, signal: controller.signal }, getFFmpeg)
    const exported = withFfmpegJob({ preview: false }, async () => {
      const ff = await getFFmpeg()
      await ff.exec(['export'])
    })
    const worker = await waitForCommand()
    controller.abort()
    expect(worker.terminate).not.toHaveBeenCalled()
    worker.finish()
    await exported
    expect(mocks.workers).toHaveLength(1)
  })

  it('releases a stalled engine fetch and does not recreate its worker after late completion', async () => {
    const resources: Array<(url: string) => void> = []
    mocks.urls.mockImplementation(() => new Promise<string>((resolve) => { resources.push(resolve) }))
    const { getFFmpeg, withFfmpegJob } = await import('./ffmpeg')
    const controller = new AbortController()
    const preview = withFfmpegJob({ preview: true, signal: controller.signal }, getFFmpeg)
    const rejected = expect(preview).rejects.toMatchObject({ name: 'AbortError' })
    expect(resources).toHaveLength(2)
    controller.abort()
    await rejected
    mocks.urls.mockImplementation(async (url: string) => `blob:${url}`)
    await withFfmpegJob({ preview: false }, getFFmpeg)
    resources.forEach((resolve, index) => resolve(`blob:resource-${index}`))
    await Promise.resolve()
    expect(mocks.workers[0].load).not.toHaveBeenCalled()
    expect(mocks.workers).toHaveLength(2)
    expect(mocks.workers[1].load).toHaveBeenCalledOnce()
  })

  it('recovers from a failed load instead of poisoning subsequent attempts', async () => {
    mocks.load.mockRejectedValueOnce(new Error('resource load failed'))
    const { getFFmpeg, withFfmpegJob } = await import('./ffmpeg')
    await expect(withFfmpegJob({ preview: false }, getFFmpeg)).rejects.toThrow('resource load failed')
    await expect(withFfmpegJob({ preview: false }, getFFmpeg)).resolves.toBeTruthy()
    expect(mocks.workers).toHaveLength(2)
    expect(mocks.workers[0].terminate).toHaveBeenCalledOnce()
  })
})
