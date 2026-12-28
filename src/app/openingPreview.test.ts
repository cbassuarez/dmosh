// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inspectInBackground, openingPlan, openingWindow, type PreparationUpdate } from './openingPreview'
import { cachePreviewSource } from '../mosh/mediaPreparation'
import * as motion from '../mosh/motionStream'
import { inspectSourceTimeline } from '../mosh/sourceFrames'
import { matchesProxyClock, openingCount } from '../mosh/fastProxy'

vi.mock('../mosh/mediaPreparation', () => ({ cachePreviewSource: vi.fn(), MAX_BACKGROUND_BYTES: 128 * 1024 * 1024 }))
vi.mock('../mosh/sourceFrames', () => ({ inspectSourceTimeline: vi.fn() }))

class WorkerStub {
  onerror?: () => void
  onmessage?: (event: { data: PreparationUpdate }) => void
  terminate = vi.fn()
  postMessage = vi.fn()
  emit(data: PreparationUpdate) { this.onmessage?.({ data }) }
}
let worker: WorkerStub
const trim = { start: 0, end: .8 }
const original = new File(['recording'], 'movie.mov')
const prefix = { file: new File(['opening'], 'opening.mp4'), hasAudio: false, color: null }
const source = { ...prefix, file: new File(['full'], 'full.mp4') }
const timeline = { timestamps: [0, .24], width: 360, height: 240, endTime: 1 }

beforeEach(() => {
  vi.useFakeTimers()
  worker = new WorkerStub()
  vi.stubGlobal('Worker', class { constructor() { return worker } })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
function start() {
  const controller = new AbortController()
  const ready = vi.fn()
  const plan = openingPlan(trim, ready)
  const result = inspectInBackground(original, controller.signal, vi.fn(), plan)
  return { controller, ready, plan, result }
}
it('cuts on measured display times, excluding the end boundary', () => {
  expect(openingWindow({ duration: 110, width: 3288, height: 2260, fps: 60, hasAudio: false })).toEqual(trim)
  const times = [0, 250000, 500000, 855000, 970000, 990000]
  expect(openingCount(times, .5)).toBe(2)
  expect(openingCount(times, .8)).toBe(3)
  expect(openingCount(times, 2)).toBe(0)
  expect(openingCount(times, .1)).toBe(0)
})
it('rejects altered frame boundaries, lost samples and incorrect final durations', () => {
  const track = { ...timeline, startTime: 0 }
  const micros = [0, 240000, 1000000]
  expect(matchesProxyClock(track, micros, 2)).toBe(true)
  expect(matchesProxyClock({ ...track, timestamps: [0, .245] }, micros, 2)).toBe(false)
  expect(matchesProxyClock({ ...track, timestamps: [0] }, micros, 2)).toBe(false)
  expect(matchesProxyClock({ ...track, endTime: .999 }, micros, 2)).toBe(false)
})
it('reports the sample clock without releasing the opening, caching the source or finishing the worker', async () => {
  const ready = vi.fn(), onSourceTimeline = vi.fn()
  const controller = new AbortController()
  const result = inspectInBackground(original, controller.signal, vi.fn(), openingPlan(trim, ready), onSourceTimeline)
  worker.emit({ sourceTimeline: timeline })
  expect(onSourceTimeline).toHaveBeenCalledExactlyOnceWith(timeline)
  expect(ready).not.toHaveBeenCalled()
  expect(cachePreviewSource).not.toHaveBeenCalled()
  expect(worker.terminate).not.toHaveBeenCalled()
  controller.abort()
  worker.emit({ sourceTimeline: timeline })
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  expect(onSourceTimeline).toHaveBeenCalledOnce()
})
it('publishes the short clip while the same worker continues to the full timeline', async () => {
  const { ready, result } = start()
  worker.emit({ opening: prefix })
  expect(cachePreviewSource).toHaveBeenCalledExactlyOnceWith(original, prefix, trim)
  expect(ready).toHaveBeenCalledOnce()
  expect(worker.terminate).not.toHaveBeenCalled()
  worker.emit({ timeline, source })
  await expect(result).resolves.toBe(timeline)
  expect(cachePreviewSource).toHaveBeenLastCalledWith(original, source)
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
it('discards partial motion packets after device loss and caches only the completed retry', async () => {
  const old = { stop: vi.fn(), push: vi.fn(), finish: vi.fn() }
  const bytes = new Uint8Array([2])
  const retry = { stop: vi.fn(), push: vi.fn(), finish: vi.fn().mockResolvedValue(bytes) }
  const cacheMotionStream = vi.spyOn(motion, 'cacheMotionStream').mockImplementation(() => {})
  vi.spyOn(motion, 'startMotionStream').mockReturnValueOnce(old).mockReturnValueOnce(retry)
  const { result, ready } = start()
  worker.emit({ opening: prefix })
  worker.emit({ fragment: new Uint8Array([1]) })
  worker.emit({ resetStream: true })
  expect(old.stop).toHaveBeenCalledOnce()
  worker.emit({ opening: prefix })
  worker.emit({ fragment: bytes })
  worker.emit({ timeline, source, streamed: true })
  await expect(result).resolves.toBe(timeline)
  expect(ready).toHaveBeenCalledOnce()
  expect(old.push).toHaveBeenCalledOnce()
  expect(old.finish).not.toHaveBeenCalled()
  expect(retry.push).toHaveBeenCalledExactlyOnceWith(bytes)
  expect(cacheMotionStream).toHaveBeenCalledExactlyOnceWith(source.file, timeline, bytes)
})
it('defers the heavier fallback until the opening finishes', async () => {
  const { plan, ready, result } = start()
  worker.emit({ fallback: true })
  expect(ready).toHaveBeenCalledOnce()
  expect(worker.postMessage).toHaveBeenCalledOnce()
  plan.finish()
  await Promise.resolve()
  expect(worker.postMessage).toHaveBeenLastCalledWith('resume')
  worker.emit({ timeline, source })
  await expect(result).resolves.toBe(timeline)
})
it('ignores a late prefix after the deadline and a full result after removal', async () => {
  const { controller, ready, result } = start()
  vi.advanceTimersByTime(3000)
  worker.emit({ opening: prefix })
  expect(ready).toHaveBeenCalledOnce()
  controller.abort()
  worker.emit({ timeline, source })
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  expect(cachePreviewSource).not.toHaveBeenCalled()
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
it('uses the normal queue once if module worker startup fails asynchronously', async () => {
  vi.mocked(inspectSourceTimeline).mockResolvedValueOnce(timeline)
  const { plan, ready, result } = start()
  worker.onerror?.()
  expect(ready).toHaveBeenCalledOnce()
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(inspectSourceTimeline).not.toHaveBeenCalled()
  plan.finish()
  await expect(result).resolves.toBe(timeline)
  expect(inspectSourceTimeline).toHaveBeenCalledOnce()
})
it('cancels an oversized clip before it enters the shared queue', async () => {
  const controller = new AbortController()
  const file = new File(['x'], 'large.mov')
  Object.defineProperty(file, 'size', { value: 150 * 1024 * 1024 })
  const plan = openingPlan(trim, vi.fn())
  const result = inspectInBackground(file, controller.signal, vi.fn(), plan)
  expect(plan.ready).toHaveBeenCalledOnce()
  expect(worker.postMessage).not.toHaveBeenCalled()
  controller.abort()
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  expect(inspectSourceTimeline).not.toHaveBeenCalled()
})

it('does not hold the verified timeline for a converter that has not started', async () => {
  const { result } = start()
  worker.emit({ fragment: new Uint8Array([1, 2]) })
  worker.emit({ timeline, source, streamed: true })
  await expect(result).resolves.toBe(timeline)
  expect(cachePreviewSource).toHaveBeenLastCalledWith(original, source)
  expect(vi.getTimerCount()).toBe(0)
})

it('ignores both the optional motion stream and the proxy when cancelled at the full handoff', async () => {
  const { controller, result } = start()
  const cached = vi.mocked(cachePreviewSource)
  cached.mockClear()
  worker.emit({ fragment: new Uint8Array([1]) })
  worker.emit({ timeline, source, streamed: true })
  controller.abort()
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  expect(cached).not.toHaveBeenCalled()
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
