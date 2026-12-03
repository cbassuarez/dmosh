import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FFmpeg } from '@ffmpeg/ffmpeg'
import { writeAvi } from './avi'
import { clearPreparedSources } from './mediaPreparation'
import { datamosh, type MoshEffect } from './datamosh'

const runtime = vi.hoisted(() => ({
  ff: null as FFmpeg | null,
  description: 'Stream #0:0: Video: h264, yuv420p(tv, bt709)',
  listeners: new Set<(line: string) => void>(),
}))
vi.mock('./ffmpeg', () => ({
  getFFmpeg: async () => runtime.ff,
  onFfmpegLog: (listener: (line: string) => void) => {
    runtime.listeners.add(listener)
    return () => runtime.listeners.delete(listener)
  },
  onFfmpegProgress: () => () => {},
}))

function engine() {
  const commands: string[][] = []
  const head = new Uint8Array(12)
  head.set([0x52, 0x49, 0x46, 0x46], 0)
  head.set([0x41, 0x56, 0x49, 0x20], 8)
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
      return 0
    }),
  }
  runtime.ff = ff as unknown as FFmpeg
  return commands
}

beforeEach(() => {
  clearPreparedSources()
  runtime.listeners.clear()
  runtime.description = 'Stream #0:0: Video: h264, yuv420p(tv, bt709)'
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
