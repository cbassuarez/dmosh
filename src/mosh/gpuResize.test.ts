import { afterEach, expect, it, vi } from 'vitest'
import { canScale, chooseCurve, nv12Layout, previewScaler } from './gpuResize'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('limits GPU work to large frames and bounded downscales', () => {
  expect(canScale(3288, 2260, 360, 246, 6229)).toBe(true)
  expect(canScale(1080, 1920, 202, 360, 2000)).toBe(true)
  expect(canScale(1080, 1920, 202, 360, 950)).toBe(false)
  expect(canScale(3840, 2160, 360, 202, 899)).toBe(false)
  expect(canScale(1921, 1080, 360, 202, 2500)).toBe(false)
  expect(canScale(960, 540, 360, 202, 1596)).toBe(false)
  expect(canScale(8000, 800, 360, 36, 900)).toBe(false)
  expect(canScale(3840, 2160, 360, 0, 900)).toBe(false)
})

it('packs partial words on portraits and checks real samples on both planes, excluding row padding', () => {
  const { layout, size } = nv12Layout(202, 360)
  expect(layout).toEqual([{ offset: 0, stride: 204 }, { offset: 204 * 360, stride: 204 }])
  expect(size).toBe(204 * 540)
  // Exactly 4x4 input samples per output sample. Use a padded decoder surface.
  const stride = 832
  const planes = [{ stride, offset: 0 }, { stride, offset: stride * 1440 }]
  const input = new Uint8Array(stride * 2160)
  const right = new Uint8Array(size).fill(99)
  for (let y = 0; y < 540; y++) {
    for (let x = 0; x < 202; x++) {
      const value = y < 360 ? (x + y) % 220 + 16 : x % 2 ? 150 : 96
      right[y * 204 + x] = value
      const step = y < 360 ? 1 : 2
      for (let j = 0; j < 4; j++) {
        for (let i = 0; i < 4; i++) {
          input[(y * 4 + j) * stride + (x - x % step) * 4 + x % step + i * step] = value
        }
      }
    }
  }
  const wrongUV = right.slice()
  wrongUV.fill(128, layout[1].offset)
  const wrongY = right.slice()
  wrongY.fill(27, 0, layout[1].offset)
  const select = (...results: Uint8Array[]) => chooseCurve(input, planes, 808, 1440, 202, 360, results)
  expect(select(wrongY, right, wrongUV)).toBe(1)
  expect(select(right, right, wrongUV)).toBeUndefined()
  expect(select(wrongY, wrongUV, new Uint8Array(size))).toBeUndefined()
})

const surface = { displayWidth: 1920, displayHeight: 1080, visibleRect: { width: 1920, height: 1080 } }

it('skips an unavailable adapter and unsupported decoded formats', async () => {
  const requestAdapter = vi.fn().mockRejectedValue(new Error('GPU unavailable'))
  vi.stubGlobal('navigator', { gpu: { requestAdapter }, hardwareConcurrency: 6 })
  const attempt = (format: VideoPixelFormat) => previewScaler({ ...surface, format } as VideoFrame, 360, 246, new AbortController().signal)
  await expect(attempt('I420')).resolves.toBeUndefined()
  const stretched = { ...surface, displayWidth: 2000, format: 'NV12' } as VideoFrame
  await expect(previewScaler(stretched, 360, 246, new AbortController().signal)).resolves.toBeUndefined()
  expect(requestAdapter).not.toHaveBeenCalled()
  await expect(attempt('NV12')).resolves.toBeUndefined()
  expect(requestAdapter).toHaveBeenCalledOnce()
})

it.each(['timeout', 'abort'])('releases a device arriving after %s', async reason => {
  vi.useFakeTimers()
  const destroy = vi.fn()
  let arrive!: () => void
  const requestDevice = vi.fn(() => new Promise(resolve => { arrive = () => resolve({ destroy }) }))
  const gpu = { requestAdapter: async () => ({ requestDevice }) }
  vi.stubGlobal('navigator', { gpu, hardwareConcurrency: 8 })
  const controller = new AbortController()
  const result = previewScaler({ ...surface, format: 'NV12' } as VideoFrame, 360, 246, controller.signal)
  await vi.advanceTimersByTimeAsync(0)
  expect(requestDevice).toHaveBeenCalledOnce()
  if (reason === 'abort') controller.abort()
  else await vi.advanceTimersByTimeAsync(900)
  await expect(result).resolves.toBeUndefined()
  arrive()
  await vi.advanceTimersByTimeAsync(0)
  expect(destroy).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
