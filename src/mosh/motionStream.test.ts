import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeAvi } from './avi'
import { fitVideoFilter } from './mediaPreparation'
import { cacheMotionStream, startMotionStream } from './motionStream'
import { cachedTranscode, clearTranscodes, transcodeKey } from './transcodeCache'

vi.mock('./ffmpeg', () => ({ loadCoreURLs: async () => ({ coreURL: 'blob:core', wasmURL: 'blob:wasm' }) }))

class Converter {
  postMessage = vi.fn()
  terminate = vi.fn()
  onmessage?: (event: { data: Uint8Array | { frame: number } | null }) => void
  onerror?: () => void
}

let worker: Converter
beforeEach(() => {
  vi.useFakeTimers()
  worker = new Converter()
  vi.stubGlobal('Worker', class { constructor() { return worker } })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  clearTranscodes()
})

describe('speculative motion conversion', () => {
  it('waits until the opening has played and transfers ordered fragments to one converter', async () => {
    let ready!: () => void
    const motion = startMotionStream(new Promise<void>(resolve => { ready = resolve }))
    const packet = new Uint8Array([42])
    motion.push(packet)
    await vi.advanceTimersByTimeAsync(0)
    expect(worker.postMessage).not.toHaveBeenCalled()
    ready()
    await vi.advanceTimersByTimeAsync(0)
    const done = motion.finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(worker.postMessage.mock.calls.map(([msg]) => msg)).toEqual([
      expect.objectContaining({ args: expect.arrayContaining(['mpeg4', '9999', '8', '1:25']) }), packet, null,
    ])
    worker.onmessage?.({ data: packet })
    await expect(done).resolves.toBe(packet)
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives up promptly if the converter hangs and ignores a late reply', async () => {
    const motion = startMotionStream(Promise.resolve())
    await vi.advanceTimersByTimeAsync(0)
    const done = motion.finish()
    await vi.advanceTimersByTimeAsync(750)
    worker.onmessage?.({ data: new Uint8Array([42]) })
    await expect(done).resolves.toBeUndefined()
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('keeps a progressing converter alive until its final frames arrive', async () => {
    const motion = startMotionStream(Promise.resolve())
    await vi.advanceTimersByTimeAsync(0)
    worker.onmessage?.({ data: { frame: 4200 } })
    const done = motion.finish()
    for (const frame of [4600, 5000, 5400, 5800, 6200]) {
      await vi.advanceTimersByTimeAsync(1100)
      worker.onmessage?.({ data: { frame } })
    }
    expect(worker.terminate).not.toHaveBeenCalled()
    const avi = new Uint8Array([42])
    worker.onmessage?.({ data: avi })
    await expect(done).resolves.toBe(avi)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('counts only advancing frames and stops when encoding stalls', async () => {
    const motion = startMotionStream(Promise.resolve())
    await vi.advanceTimersByTimeAsync(0)
    const done = motion.finish()
    await vi.advanceTimersByTimeAsync(500)
    worker.onmessage?.({ data: { frame: 12 } })
    for (const frame of [12, 11, Infinity, 13.5]) {
      await vi.advanceTimersByTimeAsync(450)
      worker.onmessage?.({ data: { frame } })
    }
    expect(worker.terminate).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    await expect(done).resolves.toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('bounds the total wait even when progress continues', async () => {
    const motion = startMotionStream(Promise.resolve())
    await vi.advanceTimersByTimeAsync(0)
    const done = motion.finish()
    for (let frame = 1; frame <= 15; frame++) {
      worker.onmessage?.({ data: { frame } })
      await vi.advanceTimersByTimeAsync(1000)
    }
    await expect(done).resolves.toBeUndefined()
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['cancel', 'error', 'failure'])('cleans up during a progressing tail on %s', async reason => {
    const motion = startMotionStream(Promise.resolve())
    await vi.advanceTimersByTimeAsync(0)
    const done = motion.finish()
    worker.onmessage?.({ data: { frame: 1 } })
    if (reason === 'cancel') motion.stop()
    else if (reason === 'error') worker.onerror?.()
    else worker.onmessage?.({ data: null })
    worker.onmessage?.({ data: { frame: 2 } })
    await expect(done).resolves.toBeUndefined()
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels pending startup and never posts a fragment after cancellation', async () => {
    const motion = startMotionStream(Promise.resolve())
    motion.push(new Uint8Array([1]))
    motion.stop()
    await vi.advanceTimersByTimeAsync(0)
    await expect(motion.finish()).resolves.toBeUndefined()
    expect(worker.postMessage).not.toHaveBeenCalled()
  })

  it('only stores a complete I/P stream against the verified proxy and matching recipe', () => {
    const head = new Uint8Array(124)
    const view = new DataView(head.buffer)
    head.set(new TextEncoder().encode('RIFF    AVI strh'))
    head.set(new TextEncoder().encode('vids'), 20)
    head.set(new TextEncoder().encode('strf'), 76)
    for (const [offset, value] of [[16, 56], [40, 1], [44, 25], [80, 40], [84, 40], [88, 360], [92, 202]]) {
      view.setUint32(offset, value, true)
    }
    const avi = (...codes: number[]) => writeAvi(head, codes.map(code => ({ id: '00dc', data: new Uint8Array([0, 0, 1, 0xb6, code]) })))
    const file = new File(['proxy'], 'test.mp4')
    const timeline = { width: 360, height: 202, timestamps: [0, 0.03], endTime: 0.08 }
    const key = (source = file, qscale = 8) => transcodeKey(source, 'effect', fitVideoFilter(360), 9999, qscale, true, null, false)
    for (const bad of [avi(0), avi(0, 128), avi(64, 64)]) cacheMotionStream(file, timeline, bad)
    cacheMotionStream(file, { ...timeline, width: 358 }, avi(0, 64))
    expect(cachedTranscode(key())).toBeUndefined()
    cacheMotionStream(file, timeline, avi(0, 64))
    expect(cachedTranscode(key())?.chunks).toHaveLength(2)
    expect(cachedTranscode(key(file, 6))).toBeUndefined()
    expect(cachedTranscode(key(new File(['proxy'], 'test.mp4')))).toBeUndefined()
  })
})
