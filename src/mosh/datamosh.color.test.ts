import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FFmpeg } from '@ffmpeg/ffmpeg'
import { writeAvi } from './avi'
import { clearPreparedSources } from './mediaPreparation'
import { datamosh, type MoshEffect } from './datamosh'
import { getRenderReference } from './renderArtifacts'

const runtime = vi.hoisted(() => ({
  ff: null as FFmpeg | null,
  description: 'Stream #0:0: Video: h264, yuv420p(tv, bt709)',
  listeners: new Set<(line: string) => void>(),
  progress: new Set<(ratio: number) => void>(),
}))
vi.mock('./frameTimeline', () => ({
  inspectFrameTimeline: async () => ({ timestamps: [0, 0.04], endTime: 0.1, startTime: 0, width: 16, height: 16 }),
}))
vi.mock('./ffmpeg', () => ({
  getFFmpeg: async () => runtime.ff,
  onFfmpegLog: (listener: (line: string) => void) => {
    runtime.listeners.add(listener)
    return () => runtime.listeners.delete(listener)
  },
  onFfmpegProgress: (_ff: FFmpeg, listener: (ratio: number) => void) => {
    runtime.progress.add(listener)
    return () => runtime.progress.delete(listener)
  },
}))

function engine(duringExec?: (output: string) => void) {
  const commands: string[][] = []
  // Minimal 16x16 video stream with the ordinal 25 fps AVI work clock.
  const head = new Uint8Array(124)
  const view = new DataView(head.buffer)
  const ascii = new TextEncoder()
  head.set(ascii.encode('RIFF'), 0)
  head.set(ascii.encode('AVI strh'), 8)
  view.setUint32(16, 56, true)
  head.set(ascii.encode('vids'), 20)
  view.setUint32(40, 1, true)
  view.setUint32(44, 25, true)
  head.set(ascii.encode('strf'), 76)
  view.setUint32(80, 40, true)
  view.setUint32(84, 40, true)
  view.setInt32(88, 16, true)
  view.setInt32(92, 16, true)
  const avi = writeAvi(head, [
    { id: '00dc', data: new Uint8Array([0, 0, 1, 0xb6, 0]) },
    { id: '00dc', data: new Uint8Array([0, 0, 1, 0xb6, 0x40]) },
  ])
  const ff = {
    writeFile: vi.fn(async () => {}),
    deleteFile: vi.fn(async () => {}),
    readFile: vi.fn(async (name: string) => name.endsWith('.avi') ? avi : new Uint8Array([1, 2, 3])),
    exec: vi.fn(async (args: string[]): Promise<number> => {
      commands.push(args)
      if (args.length === 2) {
        for (const listener of runtime.listeners) listener(runtime.description)
        return 1
      }
      duringExec?.(args[args.length - 1])
      return 0
    }),
  }
  runtime.ff = ff as unknown as FFmpeg
  return commands
}

beforeEach(() => {
  clearPreparedSources()
  runtime.listeners.clear()
  runtime.progress.clear()
  runtime.description = 'Stream #0:0: Video: h264, yuv420p(tv, bt709)'
})

describe('timed preview progress', () => {
  function emitFrames(output: string) {
    // A bad duration ratio must not advance a timed preview to the end.
    for (const listener of runtime.progress) listener(0.25)
    const counts = output === 'work.avi' ? [1, 1, 0, 3, 2] : [2, 2, 1, 4, 5]
    for (const n of counts) for (const listener of runtime.listeners) listener(`frame=   ${n} fps= 32`)
  }
  const clip = () => new File(['source'], 'clip.mp4')
  const options = { effect: 'bloom' as const, intensity: 2 / 3, frameRange: { in: 0, out: 2 } }

  it('counts two source frames, then five result frames, ignoring stale or invalid counts', async () => {
    engine(emitFrames)
    const report = vi.fn()
    await datamosh([clip()], { ...options, preview: true }, report)
    const ratios = (phase: string) => report.mock.calls.filter(([, name]) => name === phase)
      .map(([ratio]) => Math.round(ratio * 100))
    expect(ratios('Transcoding')).toEqual([35, 45, 55])
    expect(ratios('Encoding')).toEqual([60, 74, 88, 95])
    expect(runtime.listeners.size).toBe(0)
    expect(runtime.progress.size).toBe(0)
  })

  it('preserves duration progress on exports and two-source previews', async () => {
    engine(emitFrames)
    const report = vi.fn()
    await datamosh([clip()], options, report)
    expect(report).toHaveBeenCalledWith(0.35 + 0.25 * 0.2, 'Transcoding')
    expect(report).toHaveBeenCalledWith(0.6 + 0.25 * 0.35, 'Encoding')
    report.mockClear()
    await datamosh([clip(), clip()], { effect: 'transition', preview: true }, report)
    expect(report).toHaveBeenCalledWith(0.4 + 0.25 * 0.2, 'Transcoding clip A')
    expect(report).toHaveBeenCalledWith(0.82 + 0.25 * 0.18, 'Encoding')
  })
})

describe('color provenance across the metadata-free AVI boundary', () => {
  it('restores known709input metadata before decoding AVI, then writes matching output tags', async () => {
    const commands = engine()
    await datamosh([new File(['source'], 'clip.mp4')], { effect: 'shuffle', maxDimension: 360 })
    const encode = commands.find((args) => args.includes('m.avi'))!
    const inputIndex = encode.indexOf('-i')
    const outputIndex = encode.indexOf('-an')
    const inputArgs = encode.slice(0, inputIndex)
    const outputArgs = encode.slice(outputIndex)
    for (const [flag, value] of [['-colorspace', 'bt709'], ['-color_trc', 'bt709'], ['-color_primaries', 'bt709'], ['-color_range', 'tv']]) {
      expect(inputArgs[inputArgs.indexOf(flag) + 1]).toBe(value)
      expect(outputArgs[outputArgs.indexOf(flag) + 1]).toBe(value)
    }
  })

  it('does not invent709input or output metadata for untagged footage', async () => {
    const commands = engine()
    runtime.description = 'Stream #0:0: Video: h264, yuv420p'
    await datamosh([new File(['source'], 'clip.mp4')], { effect: 'shuffle', maxDimension: 360 })
    const encode = commands.find((args) => args.includes('m.avi'))!
    expect(encode).not.toContain('-colorspace')
    expect(encode).not.toContain('-color_trc')
  })
})

describe('clean video work during web renders', () => {
  const full = { in: 0, out: 2 }
  const clip = () => new File(['source'], 'clip.mp4')

  it('preserves variable frame times without a clean encode or merge for a whole-frame download', async () => {
    const commands = engine()
    const result = await datamosh([clip()], { effect: 'bloom', intensity: 2 / 3, frameRange: full, comparison: false })
    const encode = commands.find(args => args.includes('m.avi'))!
    expect(encode[encode.indexOf('-bsf:v') + 1]).toMatch(/setts=.*40000.*60000/)
    expect(encode[encode.indexOf('-fps_mode') + 1]).toBe('passthrough')
    expect(encode).not.toContain('-filter_complex')
    expect(commands.flat()).not.toContain('clean-input.avi')
    expect(commands.flat()).not.toContain('clean-reference.mp4')
    expect(getRenderReference(result)).toBeUndefined()
  })

  it.each([
    { frameRange: { in: 0, out: 1 } },
    { frameRange: { ...full, invert: true } },
    { frameRange: { in: 1, out: 2 }, trimToFrameRange: true },
    { frameRange: full, mask: { kind: 'rectangle' as const, points: [{ x: 0, y: 0 }, { x: 0.5, y: 1 }] } },
  ])('retains the clean pixels for a selective download %o', async options => {
    const commands = engine()
    const result = await datamosh([clip()], { effect: 'bloom', ...options, comparison: false })
    const encode = commands.find(args => args.includes('m.avi'))!
    expect(encode).toContain('clean-mapped.avi')
    expect(encode[encode.indexOf('-filter_complex') + 1]).toContain('maskedmerge')
    expect(commands.flat()).not.toContain('clean-reference.mp4')
    expect(getRenderReference(result)).toBeUndefined()
  })

  it.each([{ preview: true, comparison: false }, { comparison: true }])('keeps a matched original for %o', async options => {
    const commands = engine()
    const result = await datamosh([clip()], { effect: 'bloom', frameRange: full, ...options })
    const reference = commands.find(args => args.includes('clean-reference.mp4'))!
    expect(reference[reference.indexOf('-fps_mode') + 1]).toBe('passthrough')
    expect(getRenderReference(result)?.type).toBe('video/mp4')
  })

  it('skips both clean transcodes for a two-clip download', async () => {
    const commands = engine()
    const result = await datamosh([clip(), clip()], { effect: 'transition', comparison: false })
    expect(commands.flat().some(arg => arg.startsWith('transition-clean'))).toBe(false)
    expect(getRenderReference(result)).toBeUndefined()
  })
})

describe('compression is independent of effect amount at the encoder', () => {
  it.each<MoshEffect>(['bloom', 'bloomBurst', 'shuffle', 'stutter', 'sort', 'reverse'])('keeps the requested qscale fixed when %s amount changes', async (effect) => {
    for (const intensity of [0, 0.35, 0.7, 1]) {
      const commands = engine()
      await datamosh([new File(['source'], 'clip.mp4')], { effect, intensity, compression: 8, maxDimension: 360 })
      const transcode = commands.find((args) => args.includes('mpeg4'))!
      expect(transcode[transcode.indexOf('-qscale:v') + 1]).toBe('8')
    }
  })

  it('uses one explicit compression for both transition inputs', async () => {
    const commands = engine()
    await datamosh([new File(['A'], 'a.mp4'), new File(['B'], 'b.mp4')], { effect: 'transition', intensity: 0.1, compression: 6.5 })
    const transcodes = commands.filter((args) => args.includes('mpeg4'))
    expect(transcodes).toHaveLength(2)
    expect(transcodes.map((args) => args[args.indexOf('-qscale:v') + 1])).toEqual(['7', '7'])
  })

  it.each([[0, '4'], [0.7, '8'], [1, '9']])('retains legacy amount-linked qscale for callers omitting compression: %s → %s', async (intensity, expected) => {
    const commands = engine()
    await datamosh([new File(['source'], 'clip.mp4')], { effect: 'shuffle', intensity })
    const transcode = commands.find((args) => args.includes('mpeg4'))!
    expect(transcode[transcode.indexOf('-qscale:v') + 1]).toBe(expected)
  })
})
