// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { observePlayback } from './playbackClock'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('samples only during visible playback and still reflects paused seeks', () => {
  const video = document.createElement('video')
  let paused = false
  let visible = true
  let active = true
  Object.defineProperties(video, { paused: { get: () => paused }, readyState: { value: 4 } })
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => !visible)
  const pending = new Map<number, FrameRequestCallback>()
  let next = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { pending.set(++next, callback); return next })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => pending.delete(id))
  const displayFrame = () => {
    for (const [id, callback] of Array.from(pending)) { pending.delete(id); callback(0) }
  }
  const read = vi.fn(() => video.currentTime)
  const stop = observePlayback([video], () => video, () => active, read)
  expect(pending.size).toBe(1)
  for (const seconds of [0.017, 0.034, 0.051]) {
    video.currentTime = seconds
    displayFrame()
    expect(read).toHaveLastReturnedWith(seconds)
    expect(pending.size).toBe(1)
  }
  video.dispatchEvent(new Event('waiting'))
  expect(pending.size).toBe(0)
  video.dispatchEvent(new Event('playing'))
  expect(pending.size).toBe(1)
  visible = false
  document.dispatchEvent(new Event('visibilitychange'))
  expect(pending.size).toBe(0)
  visible = true
  document.dispatchEvent(new Event('visibilitychange'))
  expect(pending.size).toBe(1)
  paused = true
  video.dispatchEvent(new Event('pause'))
  video.currentTime = 0.3
  video.dispatchEvent(new Event('seeked'))
  expect(read).toHaveLastReturnedWith(0.3)
  expect(pending.size).toBe(0)
  paused = false
  active = false
  video.dispatchEvent(new Event('playing'))
  expect(pending.size).toBe(0)
  stop()
  const observed = read.mock.calls.length
  video.dispatchEvent(new Event('timeupdate'))
  expect(read).toHaveBeenCalledTimes(observed)
})
