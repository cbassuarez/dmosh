import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FFmpeg } from '@ffmpeg/ffmpeg'
import { cachePreviewSource, clearPreparedSources, execChecked, fitVideoFilter, prepareMoshSource, restoreSourceAudio, validateTrim } from './mediaPreparation'

const listeners = vi.hoisted(() => new Set<(line: string) => void>())
vi.mock('./ffmpeg', () => ({
  onFfmpegLog: (handler: (line: string) => void) => { listeners.add(handler); return () => listeners.delete(handler) },
  onFfmpegProgress: () => () => {},
}))

function engine(description = 'Stream #0:0: Video: h264, yuv420p(tv, bt709)') {
  const commands: string[][] = []
  const deleted: string[] = []
  const api = {
    writeFile: vi.fn(async () => {}),
    readFile: vi.fn(async () => new Uint8Array([1, 2, 3])),
    deleteFile: vi.fn(async (name: string) => { deleted.push(name) }),
    exec: vi.fn(async (args: string[]): Promise<number> => {
      commands.push(args)
      if (args.length === 2) {
        for (const listener of listeners) {
          listener(description)
          listener('Stream #0:1: Audio: aac, 48000 Hz, stereo')
        }
        return 1 // Input inspection deliberately has no output.
      }
      return 0
    }),
  }
  return { ff: api as unknown as FFmpeg, api, commands, deleted }
}

beforeEach(() => clearPreparedSources())
afterEach(() => { clearPreparedSources(); vi.useRealTimers(); listeners.clear() })

describe('selected source preparation', () => {
  it('shares packets only with the exact preview trim, never the full clip or export', async () => {
    const { ff, commands } = engine()
    const file = new File(['recording'], 'recording.mov')
    const trim = { start: 0, end: .846 }
    const opener = { file: new File(['prefix'], 'opening.mp4'), hasAudio: false, color: null }
    cachePreviewSource(file, opener, trim)
    expect(await prepareMoshSource(ff, file, 360, { ...trim })).toBe(opener)
    expect(commands).toHaveLength(0)
    const full = await prepareMoshSource(ff, file, 360)
    expect(full).not.toBe(opener)
    expect(await prepareMoshSource(ff, file, 360, trim)).toBe(opener)
    expect(await prepareMoshSource(ff, file, 960, trim)).not.toBe(opener)
    expect(commands).toHaveLength(4)
  })

  it('caches a preview-size decode and prepares export resolution only on request', async () => {
    const { ff, commands } = engine()
    const original = new File(['phone'], 'phone.mov', { type: 'video/quicktime' })
    const first = await prepareMoshSource(ff, original, 360, { start: 4, end: 6 })
    expect(await prepareMoshSource(ff, original, 360, { start: 4, end: 6 })).toBe(first)
    expect(commands).toHaveLength(2)
    expect(commands[1][commands[1].indexOf('-vf') + 1]).toContain("min(360,ih)")
    const exported = await prepareMoshSource(ff, original, 960, { start: 4, end: 6 })
    expect(exported).not.toBe(first)
    expect(commands).toHaveLength(4)
    expect(commands[1].slice(0, 6)).toEqual(['-ss', '4', '-i', 'prepare-source.in', '-t', '2'])
    expect(commands[3][commands[3].indexOf('-vf') + 1]).toContain("min(960,ih)")
    expect(first.hasAudio).toBe(true)
    expect(first.color).toBe('bt709')
  })

  it('does not confuse two different imported files with the same filename', async () => {
    const { ff, commands } = engine()
    await prepareMoshSource(ff, new File(['one'], 'clip.mov'), 360)
    await prepareMoshSource(ff, new File(['two'], 'clip.mov'), 360)
    expect(commands).toHaveLength(4)
  })

  it('invalidates a section change and evicts the oldest of three source entries', async () => {
    const { ff, commands } = engine()
    const file = new File(['source'], 'clip.mov')
    await prepareMoshSource(ff, file, 360, { start: 0, end: 2 })
    await prepareMoshSource(ff, file, 360, { start: 2, end: 4 })
    await prepareMoshSource(ff, file, 360, { start: 4, end: 6 })
    await prepareMoshSource(ff, file, 360, { start: 0, end: 2 })
    expect(commands).toHaveLength(8)
  })

  it('expires idle cached footage after ten minutes', async () => {
    vi.useFakeTimers()
    const { ff, commands } = engine()
    const file = new File(['source'], 'clip.mov')
    await prepareMoshSource(ff, file, 360)
    vi.advanceTimersByTime(11 * 60 * 1000)
    await prepareMoshSource(ff, file, 360)
    expect(commands).toHaveLength(4)
  })

  it('tone maps identified HLG before applying709 output tags', async () => {
    const { ff, commands } = engine('Stream #0:0: Video: hevc, yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67)')
    await prepareMoshSource(ff, new File(['HDR'], 'hdr.mov'), 960)
    const args = commands[1]
    expect(args[args.indexOf('-vf') + 1]).toContain('zscale=t=linear')
    expect(args[args.indexOf('-vf') + 1]).toContain('tonemap=tonemap=hable')
    expect(args).toContain('-color_trc')
  })

  it('does not assert709 for an untagged input', async () => {
    const { ff, commands } = engine('Stream #0:0: Video: h264, yuv420p')
    const source = await prepareMoshSource(ff, new File(['SDR'], 'untagged.mp4'), 360)
    expect(source.color).toBeNull()
    expect(commands[1]).not.toContain('-color_trc')
    expect(commands[1][commands[1].indexOf('-vf') + 1]).not.toContain('tonemap')
  })

  it('checks normalization failures and cleans temporary data without caching a failed result', async () => {
    const { ff, api, deleted } = engine()
    api.exec.mockImplementation(async (args) => args.length === 2 ? 1 : 42)
    const file = new File(['invalid'], 'clip.mov')
    await expect(prepareMoshSource(ff, file, 360)).rejects.toThrow('FFmpeg 42')
    expect(deleted).toEqual(['prepare-source.in', 'prepare-source.mp4'])
    await expect(prepareMoshSource(ff, file, 360)).rejects.toThrow()
    expect(api.writeFile).toHaveBeenCalledTimes(2)
  })

  it('uses both dimensions to cap portrait and landscape footage without stretching', () => {
    expect(fitVideoFilter(360)).toContain("w='min(360,iw)':h='min(360,ih)'")
    expect(fitVideoFilter(360)).toContain('force_original_aspect_ratio=decrease:force_divisible_by=2')
  })

  it('rejects inverted, negative or non-finite selections before any decoding', () => {
    for (const trim of [{ start: 6, end: 4 }, { start: -1, end: 4 }, { start: 0, end: NaN }]) {
      expect(() => validateTrim(trim)).toThrow('valid In and Out')
    }
  })
})

describe('audio duration safety', () => {
  it('seeks to the selected audio and pads its end so -shortest follows video, preserving added mosh frames', async () => {
    const { ff, commands, deleted } = engine()
    await restoreSourceAudio(ff, new Blob(['400 visual frames']), new File(['250 source frames'], 'phone.mov'), true, { start: 4, end: 6 })
    const args = commands[0]
    expect(args.slice(0, 6)).toEqual(['-i', 'audio-video.mp4', '-ss', '4', '-i', 'audio-source.in'])
    expect(args[args.indexOf('-af') + 1]).toBe('atrim=duration=2,asetpts=PTS-STARTPTS,apad')
    expect(args[args.indexOf('-c:v') + 1]).toBe('copy')
    expect(args).toContain('-shortest')
    expect(args).not.toContain('-t') // Codec output retains its independently established visual duration.
    expect(deleted).toEqual(['audio-video.mp4', 'audio-source.in', 'audio-result.mp4'])
  })

  it('passes silent footage through without treating the absence of audio as failure', async () => {
    const { ff, commands } = engine()
    const video = new Blob(['video'])
    expect(await restoreSourceAudio(ff, video, new File(['silent'], 'silent.mp4'), false)).toBe(video)
    expect(commands).toEqual([])
  })

  it('caps GPU audio packets at the known visual endpoint without changing video encoding', async () => {
    const { ff, commands } = engine()
    await restoreSourceAudio(ff, new Blob(['48 visual frames']), new File(['audio'], 'phone.mov'), true, { start: 4, end: 6 }, 48 / 24)
    const args = commands[0]
    expect(args[args.indexOf('-t') + 1]).toBe('2')
    expect(args.indexOf('-t')).toBeGreaterThan(args.indexOf('-af'))
    expect(args[args.indexOf('-c:v') + 1]).toBe('copy')
  })

  it('rejects unknown or invalid GPU duration caps before writing any files', async () => {
    const { ff, api } = engine()
    for (const duration of [0, -1, NaN, Infinity]) {
      await expect(restoreSourceAudio(ff, new Blob(['video']), new File(['audio'], 'phone.mov'), true, undefined, duration)).rejects.toThrow('invalid duration')
    }
    expect(api.writeFile).not.toHaveBeenCalled()
  })

  it('reports an unexpected audio failure instead of returning a silent export', async () => {
    const { ff, api, deleted } = engine()
    api.exec.mockResolvedValue(1)
    await expect(restoreSourceAudio(ff, new Blob(['video']), new File(['audio'], 'phone.mov'), true)).rejects.toThrow('Could not keep the source audio')
    expect(deleted).toHaveLength(3)
  })

  it('treats resolved nonzero FFmpeg status as failure', async () => {
    const { ff, api } = engine()
    api.exec.mockResolvedValue(1)
    await expect(execChecked(ff, ['bad'])).rejects.toThrow('FFmpeg 1')
  })
})
