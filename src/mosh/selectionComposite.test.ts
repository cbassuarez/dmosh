import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FFmpeg } from '@ffmpeg/ffmpeg'
import { writeAvi } from './avi'
import { inspectFrameTimeline } from './frameTimeline'
import { matchesPacketTiming, repeatedPictureTiming, sectionTiming } from './sectionTiming'
import { prepareSelectionComposite } from './selectionComposite'
import { clearTranscodes } from './transcodeCache'

vi.mock('./frameTimeline', () => ({ inspectFrameTimeline: vi.fn() }))

const shape = { startTime: 0, width: 16, height: 16 }
describe('clean reference packet timing', () => {
  it('holds repeated VFR pictures to the next source boundary, including the final frame', () => {
    const origins = [0, 1, 1, 1, 2, 2]
    const timing = sectionTiming({ ...shape, timestamps: [0, 0.04, 0.105], endTime: 0.12 }, origins, [])
    const held = repeatedPictureTiming(3, origins, timing)!
    expect(held).toEqual({ starts: [0, 40000, 235000], durations: [40000, 195000, 30000] })
    expect(timing.durations).toEqual([40000, 65000, 65000, 65000, 15000, 15000])
    const valid = { ...shape, timestamps: [0, 0.04, 0.235], endTime: 0.265 }
    expect(matchesPacketTiming(valid, held)).toBe(true)
    expect(matchesPacketTiming({ ...valid, endTime: 0.25 }, held)).toBe(false)
    expect(matchesPacketTiming({ ...valid, timestamps: [0, 0.04, 0.236] }, held)).toBe(false)
    expect(matchesPacketTiming({ ...valid, startTime: 0.2 }, held)).toBe(false)
  })

  it.each([
    [0, 1, 2], [0, 0, 2, 2], [1, 1, 2, 2], [0, 0, 1, 1], [0, 1, 0, 2], [0, 2, 1, 2],
  ].map(origins => ({ origins })))('rejects identity, omitted or reordered frames $origins', ({ origins }) => {
    const timing = sectionTiming({ ...shape, timestamps: [0, 0.04, 0.08], endTime: 0.12 }, origins, [])
    expect(repeatedPictureTiming(3, origins, timing)).toBeUndefined()
  })
})

function fixture(count = 300) {
  const head = new Uint8Array(124)
  const text = new TextEncoder()
  head.set(text.encode('RIFF'))
  head.set(text.encode('AVI strh'), 8)
  head.set(text.encode('vids'), 20)
  head.set(text.encode('strf'), 76)
  const view = new DataView(head.buffer)
  for (const [offset, value] of [[16, 56], [40, 1], [44, 25], [80, 40], [84, 40], [88, 16], [92, 16]]) {
    view.setUint32(offset, value, true)
  }
  const input = Array.from({ length: count }, () => ({ id: '00dc', data: new Uint8Array([1, 2]) }))
  const output = input.flatMap(frame => [frame, frame])
  const prepared = new File(['proxy'], 'prepared.mp4')
  const api = {
    writeFile: vi.fn(async () => true),
    deleteFile: vi.fn(async () => true),
    readFile: vi.fn(async (name: string) => name.endsWith('.avi') ? writeAvi(head, input) : new Uint8Array([42])),
    exec: vi.fn<(args: string[]) => Promise<number>>().mockResolvedValue(0),
  }
  const source = { ...shape, timestamps: input.map((_, i) => i / 25), endTime: count / 25 }
  vi.mocked(inspectFrameTimeline).mockResolvedValue({
    ...shape, timestamps: input.map((_, i) => i * 2 / 25), endTime: count * 2 / 25,
  })
  const run = (options: Partial<Parameters<typeof prepareSelectionComposite>[7]> = {}) =>
    prepareSelectionComposite(api as unknown as FFmpeg, prepared, input, output, head, 360, null, {
      wantComparison: true, preview: true, previewStartTime: 0, decodePrefix: 0,
      timing: origins => sectionTiming(source, origins, []), ...options,
    })
  return { api, run, commands: () => api.exec.mock.calls.map(([args]) => args) }
}

beforeEach(() => {
  clearTranscodes()
  vi.mocked(inspectFrameTimeline).mockReset()
})

describe('whole-frame comparison', () => {
  it('remuxes the long clean proxy and preserves the full effect clock', async () => {
    const { run, commands } = fixture()
    const result = await run()
    expect(commands()).toHaveLength(1)
    expect(commands()[0]).toEqual(expect.arrayContaining(['copy', '-video_track_timescale', '1000000', '-bsf:v']))
    expect(result.reference?.type).toBe('video/mp4')
    expect(result.frameCount).toBe(600)
    expect(result.timing?.starts).toHaveLength(600)
    expect(result.timing?.duration).toBe(24)
  })

  it.each([
    { preview: false }, { previewStartTime: 0.1 }, { decodePrefix: 4 },
    { interval: { in: 2, out: 299 } },
    { mask: { kind: 'rectangle' as const, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] } },
  ])('retains ordinary frame mapping for %o', async options => {
    const { run, commands } = fixture()
    await run(options)
    expect(commands().flat()).not.toContain('copy')
    expect(commands().flat()).toContain('clean-mapped.avi')
  })

  it('keeps short previews unchanged', async () => {
    const { run, commands } = fixture(299)
    await run()
    expect(commands().flat()).not.toContain('copy')
  })

  it.each(['remux failure', 'lost final hold'])('falls back to the ordinary reference after %s', async problem => {
    const { run, api, commands } = fixture()
    if (problem === 'remux failure') api.exec.mockResolvedValueOnce(1)
    else vi.mocked(inspectFrameTimeline).mockResolvedValueOnce({
      ...shape, timestamps: Array.from({ length: 300 }, (_, i) => i * 2 / 25), endTime: 23.96,
    })
    const result = await run()
    expect(commands()[0]).toContain('copy')
    expect(api.deleteFile).toHaveBeenCalledWith('clean-reference.mp4')
    expect(commands().flat()).toContain('clean-mapped.avi')
    expect(result.reference?.type).toBe('video/mp4')
  })
})
