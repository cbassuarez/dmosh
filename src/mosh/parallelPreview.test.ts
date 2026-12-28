import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FFmpeg } from '@ffmpeg/ffmpeg'
import { writeAvi } from './avi'
import { inspectFrameTimeline } from './frameTimeline'
import { parallelPlan, tryParallelPreview } from './parallelPreview'
import { sectionTiming } from './sectionTiming'

vi.mock('./frameTimeline', () => ({ inspectFrameTimeline: vi.fn() }))
vi.mock('./ffmpeg', () => ({
  withPreviewEncoder: (_main: FFmpeg, run: (encoder: FFmpeg) => Promise<Blob>) => run(helper.ff),
  onFfmpegLog: () => () => {},
}))

function encoder() {
  const logs = new Set<(event: { message: string }) => void>()
  const progress = new Set<() => void>()
  const exec = vi.fn(async (args: string[]) => {
    const frames = args[args.indexOf('-frames:v') + 1]
    for (const listener of logs) listener({ message: 'frame= ' + frames })
    return 0
  })
  const ff = {
    on: (type: string, fn: () => void) => type === 'progress' ? progress.add(fn) : logs.add(fn),
    off: (type: string, fn: () => void) => type === 'progress' ? progress.delete(fn) : logs.delete(fn),
    exec, readFile: async () => new Uint8Array([1]), writeFile: vi.fn(), deleteFile: vi.fn(async () => {}),
  } as unknown as FFmpeg
  return { logs, progress, exec, ff }
}

let helper: ReturnType<typeof encoder>
const count = 1500
const head = new Uint8Array(124)
const view = new DataView(head.buffer)
head.set(new TextEncoder().encode('RIFF    AVI strh'))
view.setUint32(16, 56, true)
head.set(new TextEncoder().encode('vids'), 20)
view.setUint32(40, 1, true)
view.setUint32(44, 25, true)
head.set(new TextEncoder().encode('strf'), 76)
view.setUint32(80, 40, true)
view.setUint32(84, 40, true)
view.setInt32(88, 320, true)
view.setInt32(92, 180, true)
const avi = writeAvi(head, Array.from({ length: count }, (_, i) => ({
  id: '00dc', data: new Uint8Array([0, 0, 1, 0xb6, i === 0 ? 0 : 64]),
})))
const timeline = { startTime: 0, width: 320, height: 180, endTime: 60.01,
  timestamps: Array.from({ length: count }, (_, i) => i * 0.04 + (i >= 750 ? 0.01 : 0)) }
const timing = sectionTiming(timeline, timeline.timestamps.map((_, i) => i), [])
const direct = { timing, inputArgs: [], filter: undefined, frameCount: count }

beforeEach(() => {
  helper = encoder()
  vi.stubGlobal('navigator', { hardwareConcurrency: 8, deviceMemory: 8 })
  vi.mocked(inspectFrameTimeline).mockResolvedValue(timeline)
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('parallel whole-frame preview', () => {
  it('skips short, filtered, untimed and memory-constrained previews', () => {
    expect(parallelPlan(avi, { ...direct, frameCount: 1200 })).toBeUndefined()
    expect(parallelPlan(avi, { ...direct, timing: undefined })).toBeUndefined()
    expect(parallelPlan(avi, { ...direct, filter: 'maskedmerge' })).toBeUndefined()
    vi.stubGlobal('navigator', { hardwareConcurrency: 8, deviceMemory: 2 })
    expect(parallelPlan(avi, direct)).toBeUndefined()
  })

  it('decodes both halves from the beginning and restores the full variable-rate clock once', async () => {
    const main = encoder()
    const plan = parallelPlan(avi, direct)!
    const progress = vi.fn()
    expect(plan.avi.buffer).not.toBe(avi.buffer)
    expect((await tryParallelPreview(main.ff, plan, 'bt709', progress))?.type).toBe('video/mp4')
    expect(helper.ff.writeFile).toHaveBeenCalledWith('m.avi', avi)
    expect(helper.exec.mock.calls[0][0]).toContain('trim=start_frame=750,setpts=PTS-STARTPTS')
    for (const worker of [main, helper]) {
      const args = worker.exec.mock.calls[0][0]
      expect(args).toContain('bt709')
      expect(args).not.toContain('-ss')
      expect(args[args.indexOf('-frames:v') + 1]).toBe('750')
      expect(args[args.indexOf('-crf') + 1]).toBe('20')
      expect(worker.logs.size).toBe(0)
    }
    const join = main.exec.mock.calls[1][0]
    expect(join).toContain('concat:first.h264|last.h264')
    expect(join).toContain('copy')
    expect(join[join.indexOf('-bsf:v') + 1]).toContain('50000')
    expect(progress.mock.calls.map(([ratio]) => ratio)).toEqual([0.49, 0.98, 1])
  })

  it('rejects a lost final hold or an incomplete encode without deleting the fallback input', async () => {
    const main = encoder()
    const plan = parallelPlan(avi, direct)!
    vi.mocked(inspectFrameTimeline).mockResolvedValueOnce({ ...timeline, endTime: 60 })
    expect(await tryParallelPreview(main.ff, plan, null)).toBeUndefined()
    helper.exec.mockResolvedValueOnce(1)
    expect(await tryParallelPreview(main.ff, plan, null)).toBeUndefined()
    expect(main.exec).toHaveBeenCalledTimes(3)
    expect(main.ff.deleteFile).not.toHaveBeenCalledWith('m.avi')
    expect(main.ff.deleteFile).toHaveBeenCalledWith('first.h264')
  })

  it('resets the helper inactivity limit on progress and waits for the first encoder before fallback', async () => {
    vi.useFakeTimers()
    const main = encoder()
    let finish!: () => void
    main.exec.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(0) }))
    helper.exec.mockImplementationOnce(() => new Promise((_, reject) => {
      helper.ff.terminate = vi.fn(() => reject(new Error('terminated')))
    }))
    const settled = vi.fn()
    const result = tryParallelPreview(main.ff, parallelPlan(avi, direct)!, null).then(settled)
    await vi.advanceTimersByTimeAsync(15_000)
    for (const tick of helper.progress) tick()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(helper.ff.terminate).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(helper.ff.terminate).toHaveBeenCalledOnce()
    expect(settled).not.toHaveBeenCalled()
    finish()
    await result
    expect(settled).toHaveBeenCalledWith(undefined)
    expect(helper.progress.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})
