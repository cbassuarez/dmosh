import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearPreparedSources } from './mediaPreparation'
import { queueMediaTask } from './processQueue'
import { inspectSourceTimeline } from './sourceFrames'

const state = vi.hoisted(() => ({
  workers: [] as TestWorker[],
  timeline: vi.fn(),
  hold: false,
}))
vi.mock('./backend', () => ({ activeBackend: {} }))
vi.mock('./frameTimeline', () => ({ inspectFrameTimeline: state.timeline }))
vi.mock('@ffmpeg/util', () => ({ toBlobURL: async (url: string) => `blob:${url}` }))
vi.mock('@ffmpeg/ffmpeg', () => ({ get FFmpeg() { return TestWorker } }))

// Exercise the real queue, worker ownership, inspection and preparation.
class TestWorker {
  private listeners = new EventTarget()
  private reject?: (reason: Error) => void
  finish?: (code: number) => void
  constructor() { state.workers.push(this) }
  on = this.listeners.addEventListener.bind(this.listeners)
  off = this.listeners.removeEventListener.bind(this.listeners)
  progress(progress: number, time: number) {
    this.listeners.dispatchEvent(Object.assign(new Event('progress'), { progress, time }))
  }
  log(message: string) {
    this.listeners.dispatchEvent(Object.assign(new Event('log'), { message }))
  }
  load = vi.fn(async () => true)
  writeFile = vi.fn(async () => true)
  deleteFile = vi.fn(async () => true)
  readFile = vi.fn(async () => new Uint8Array([42]))
  terminate = vi.fn(() => this.reject?.(new Error('terminated')))
  exec = vi.fn(async (args: string[]) => {
    if (args.length === 2) return 1
    if (!state.hold) return 0
    return new Promise<number>((resolve, reject) => {
      this.finish = resolve
      this.reject = reject
    })
  })
}

const file = () => new File(['video'], 'recording.mp4')
const latestWorker = () => state.workers[state.workers.length - 1]
const timeline = { timestamps: [0, 0.04], endTime: 0.08, width: 16, height: 16 }
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
beforeEach(() => {
  vi.useFakeTimers()
  state.timeline.mockReset().mockResolvedValue(timeline)
  state.hold = false
  clearPreparedSources()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('source inspection', () => {
  it('forwards measured progress and lets advancing frames or media time outlive the idle limit', async () => {
    state.hold = true
    const report = vi.fn()
    const onPrepared = vi.fn()
    const result = inspectSourceTimeline(file(), undefined, report, onPrepared)
    await tick(25_000)
    const worker = latestWorker()
    worker.progress(0.3, 300)
    expect(report).toHaveBeenLastCalledWith('Preparing clip', 0.3)
    await tick(25_000)
    worker.progress(NaN, 600)
    await tick(25_000)
    worker.log('frame=   47 fps=0.9 time=00:00:03')
    await tick(25_000)
    worker.finish!(0)
    await expect(result).resolves.toEqual(timeline)
    expect(report).toHaveBeenLastCalledWith('Reading frame timestamps')
    expect(onPrepared).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ file: expect.any(File) }))
    expect(worker.terminate).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('terminates a frozen encode even when identical progress repeats, then retries on a clean worker', async () => {
    state.hold = true
    const clip = file()
    const failure = expect(inspectSourceTimeline(clip)).rejects.toMatchObject({ name: 'SourceStalledError' })
    await tick()
    const worker = latestWorker()
    worker.progress(0.16, 160)
    await tick(20_000)
    worker.progress(0.16, 160)
    state.hold = false
    const retry = inspectSourceTimeline(clip)
    await tick(10_001)
    await failure
    expect(worker.terminate).toHaveBeenCalledOnce()
    await expect(retry).resolves.toEqual(timeline)
    expect(latestWorker()).not.toBe(worker)
    expect(state.timeline).toHaveBeenCalledOnce()
  })

  it('releases a blocked file read, and ignores the bytes if they arrive after retry', async () => {
    const clip = file()
    let late!: (bytes: ArrayBuffer) => void
    vi.spyOn(clip, 'arrayBuffer').mockReturnValueOnce(new Promise(resolve => { late = resolve }))
    const failure = expect(inspectSourceTimeline(clip)).rejects.toMatchObject({ name: 'SourceStalledError' })
    await tick(30_001)
    await failure
    const worker = latestWorker()
    worker.writeFile.mockClear()
    await expect(inspectSourceTimeline(clip)).resolves.toEqual(timeline)
    late(new ArrayBuffer(2))
    await tick()
    expect(worker.writeFile).not.toHaveBeenCalled()
    expect(state.timeline).toHaveBeenCalledOnce()
  })

  it('does not publish a stale prepared source when timeline parsing stalls', async () => {
    const onPrepared = vi.fn()
    let late!: (value: typeof timeline) => void
    state.timeline.mockReturnValueOnce(new Promise(resolve => { late = resolve }))
    const result = inspectSourceTimeline(file(), undefined, undefined, onPrepared)
    const failure = expect(result).rejects.toMatchObject({ name: 'SourceStalledError' })
    await tick(30_001)
    await failure
    late(timeline)
    await tick()
    expect(onPrepared).not.toHaveBeenCalled()
  })

  it('does not charge time spent in the queue or a hidden tab, and honors explicit cancellation', async () => {
    let release!: () => void
    const other = queueMediaTask(() => new Promise<void>(resolve => { release = resolve }))
    const visibility = Object.assign(new EventTarget(), { hidden: false })
    vi.stubGlobal('document', visibility)
    const controller = new AbortController()
    state.hold = true
    const report = vi.fn()
    const cancelled = expect(inspectSourceTimeline(file(), controller.signal, report)).rejects.toMatchObject({ name: 'AbortError' })
    await tick(180_000)
    expect(report).not.toHaveBeenCalled()
    release()
    await other
    await tick(15_000)
    visibility.hidden = true
    visibility.dispatchEvent(new Event('visibilitychange'))
    await tick(180_000)
    visibility.hidden = false
    visibility.dispatchEvent(new Event('visibilitychange'))
    await tick(25_000)
    const worker = latestWorker()
    expect(worker.terminate).not.toHaveBeenCalled()
    controller.abort()
    await cancelled
    await tick()
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})
