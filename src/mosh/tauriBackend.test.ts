import { beforeEach, describe, expect, it, vi } from 'vitest'
import { checkNativeSource, tauriBackend } from './tauriBackend'
import { getComparisonNote, getRenderReference } from './renderArtifacts'

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: mocks.invoke,
  Channel: class { onmessage?: (message: unknown) => void },
}))

beforeEach(() => {
  mocks.invoke.mockReset()
  let staged = 0
  mocks.invoke.mockImplementation(async (command: string, args: { comparison?: boolean }) => {
    if (command === 'stage_source') return `source-${++staged}`
    if (command === 'cancel_mosh' || command === 'release_source') return undefined
    if (!args.comparison) return new ArrayBuffer(4)
    const envelope = new Uint8Array(16)
    envelope.set([68, 77, 67, 80])
    new DataView(envelope.buffer).setUint32(4, 4, true)
    envelope.set([1, 2, 3, 4], 8)
    envelope.set([5, 6, 7, 8], 12)
    return envelope.buffer
  })
})

describe('native request identity', () => {
  it('validates an import without rendering and reuses the staged clip', async () => {
    const file = new File(['video'], 'phone.mov')
    await checkNativeSource(file, new AbortController().signal)
    expect(mocks.invoke).toHaveBeenCalledWith('check_source', { id: 'source-1' })
    expect(mocks.invoke).not.toHaveBeenCalledWith('mosh', expect.anything())
    await tauriBackend.process([file], { effect: 'bloom', preview: true })
    expect(mocks.invoke.mock.calls.filter(([cmd]) => cmd === 'stage_source')).toHaveLength(1)
    expect(mocks.invoke).toHaveBeenCalledWith('mosh', expect.objectContaining({ sourceA: 'source-1' }))
  })

  it('releases failed and cancelled candidates and never reuses their IDs', async () => {
    const file = new File(['corrupt'], 'bad.mov')
    const controller = new AbortController()
    mocks.invoke.mockResolvedValueOnce('failed').mockRejectedValueOnce(new Error('cannot decode'))
    await expect(checkNativeSource(file, controller.signal)).rejects.toThrow('cannot decode')
    expect(mocks.invoke).toHaveBeenCalledWith('release_source', { id: 'failed' })
    mocks.invoke.mockResolvedValueOnce('aborted').mockImplementationOnce(async () => controller.abort())
    await expect(checkNativeSource(file, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(mocks.invoke).toHaveBeenCalledWith('release_source', { id: 'aborted' })
  })

  it('passes a source section with exports and keeps export counting enabled by default', async () => {
    const file = new File(['video'], 'phone.mov', { type: 'video/quicktime' })
    const result = await tauriBackend.process([file], {
      effect: 'bloom', keepAudio: true, trim: { start: 4, end: 6 },
    })
    expect(mocks.invoke).toHaveBeenCalledWith('stage_source', new Uint8Array(await file.arrayBuffer()))
    expect(mocks.invoke).toHaveBeenCalledWith('mosh', expect.objectContaining({
      sourceA: expect.stringMatching(/^source-/), sourceB: null, preview: false,
      options: expect.objectContaining({
        effect: 'bloom', compression: null, keepAudio: true, trim: { start: 4, end: 6 }, maxDimension: 1280,
      }),
    }))
    expect(result.type).toBe('video/mp4')
    expect(result.size).toBe(4)
  })

  it('marks automatic previews separately from counted final exports', async () => {
    const result = await tauriBackend.process([new File(['video'], 'phone.mov')], {
      effect: 'shuffle', preview: true, maxDimension: 360, trim: { start: 1, end: 2 },
    })
    expect(mocks.invoke).toHaveBeenCalledWith('mosh', expect.objectContaining({
      preview: true,
      comparison: true,
      options: expect.objectContaining({ maxDimension: 360, trim: { start: 1, end: 2 } }),
    }))
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]))
    expect(new Uint8Array(await getRenderReference(result)!.arrayBuffer())).toEqual(new Uint8Array([5, 6, 7, 8]))
  })

  it('passes both Motion lens background modes through IPC', async () => {
    const file = new File(['video'], 'phone.mov')
    await tauriBackend.process([file], { effect: 'motionExtraction' })
    expect(mocks.invoke).toHaveBeenLastCalledWith('mosh', expect.objectContaining({
      options: expect.objectContaining({ motionBlackBackground: false }),
    }))
    await tauriBackend.process([file], { effect: 'motionExtraction', motionBlackBackground: true, preview: true })
    expect(mocks.invoke).toHaveBeenLastCalledWith('mosh', expect.objectContaining({
      preview: true,
      options: expect.objectContaining({ motionBlackBackground: true }),
    }))
  })

  it('forwards both inverted selections and requests the explicit comparison envelope', async () => {
    const frameRange = { in: 2, out: 7, invert: true }
    const mask = { kind: 'ellipse' as const, points: [{ x: 0.2, y: 0.1 }, { x: 0.8, y: 0.9 }], invert: true }
    await tauriBackend.process([new File(['video'], 'clip.mp4')], { effect: 'shuffle', frameRange, mask, comparison: true })
    expect(mocks.invoke).toHaveBeenCalledWith('mosh', expect.objectContaining({
      comparison: true, preview: false, options: expect.objectContaining({ frameRange, mask }),
    }))
  })

  it('rejects an incomplete comparison rather than returning a corrupt MP4', async () => {
    mocks.invoke.mockResolvedValue(new Uint8Array([68, 77, 67, 80, 250, 0, 0, 0, 1]).buffer)
    await expect(tauriBackend.process([new File(['video'], 'clip.mp4')], { effect: 'shuffle', comparison: true })).rejects.toThrow('incomplete')
  })

  it('does not apply a single-source trim to a two-clip transition', async () => {
    await tauriBackend.process([new File(['A'], 'a.mp4'), new File(['B'], 'b.mp4')], {
      effect: 'transition', trim: { start: 1, end: 2 },
    })
    expect(mocks.invoke).toHaveBeenCalledWith('mosh', expect.objectContaining({
      preview: false, options: expect.objectContaining({ trim: null }),
    }))
  })

  it('requests the mapped A-to-B comparison for transition previews', async () => {
    const result = await tauriBackend.process([new File(['A'], 'a.mp4'), new File(['B'], 'b.mp4')], { effect: 'transition', preview: true })
    expect(mocks.invoke).toHaveBeenCalledWith('mosh', expect.objectContaining({ comparison: true, preview: true }))
    expect(getRenderReference(result)?.size).toBe(4)
  })

  it('keeps a mixed-cadence transition playable when native comparison is unavailable', async () => {
    const envelope = new Uint8Array([68, 77, 67, 80, 4, 0, 0, 0, 1, 2, 3, 4])
    mocks.invoke.mockResolvedValue(envelope.buffer)
    const result = await tauriBackend.process([new File(['A'], 'a.mp4'), new File(['B'], 'b.mp4')], { effect: 'transition', comparison: true })
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]))
    expect(getRenderReference(result)).toBeUndefined()
    expect(getComparisonNote(result)).toBe('Original comparison unavailable for clips with different frame clocks. Preview timing is unchanged.')
  })

  it.each(['sort', 'reverse', 'shuffle'] as const)('passes explicit compression independently of %s amount through IPC', async (effect) => {
    for (const intensity of [0, 1]) {
      await tauriBackend.process([new File(['video'], 'phone.mov')], { effect, intensity, compression: 8 })
      expect(mocks.invoke).toHaveBeenLastCalledWith('mosh', expect.objectContaining({
        options: expect.objectContaining({ effect, intensity, compression: 8 }),
      }))
    }
  })

  it.each([[3, 4], [6.5, 7], [20, 9], [NaN, 8]])('normalizes explicit compression %s to %s before IPC serialization', async (compression, expected) => {
    await tauriBackend.process([new File(['video'], 'phone.mov')], { effect: 'shuffle', compression })
    expect(mocks.invoke).toHaveBeenCalledWith('mosh', expect.objectContaining({
      options: expect.objectContaining({ compression: expected }),
    }))
  })

  it('sends each clip across IPC once as a raw body, however many renders follow', async () => {
    const file = new File(['video'], 'phone.mov')
    for (const effect of ['bloom', 'shuffle', 'reverse'] as const) {
      await tauriBackend.process([file], { effect, preview: true })
    }
    const stages = mocks.invoke.mock.calls.filter(([command]) => command === 'stage_source')
    expect(stages).toHaveLength(1)
    expect(stages[0][1]).toBeInstanceOf(Uint8Array)
    const renders = mocks.invoke.mock.calls.filter(([command]) => command === 'mosh')
    expect(renders).toHaveLength(3)
    for (const [, args] of renders) {
      expect(args).not.toHaveProperty('inputA')
      expect(args.sourceA).toBe(renders[0][1].sourceA)
    }
  })

  it('cancels the native render when its preview is superseded', async () => {
    let finish: (value: ArrayBuffer) => void = () => {}
    mocks.invoke.mockImplementation(async (command: string, args: { job?: string }) => {
      if (command === 'stage_source') return 'source-x'
      if (command === 'cancel_mosh') { finish(new ArrayBuffer(0)); return undefined }
      if (command !== 'mosh') return undefined
      return new Promise<ArrayBuffer>((resolve) => { finish = resolve; void args })
    })
    const controller = new AbortController()
    const render = tauriBackend.process([new File(['video'], 'clip.mp4')], { effect: 'bloom', preview: true }, undefined, controller.signal)
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('mosh', expect.anything()))
    const job = mocks.invoke.mock.calls.find(([command]) => command === 'mosh')![1].job
    controller.abort()
    const error = await render.then(() => null, (reason: unknown) => reason)
    expect((error as DOMException | null)?.name).toBe('AbortError')
    expect(mocks.invoke).toHaveBeenCalledWith('cancel_mosh', { job })
  })

  it('reports a native cancellation as an abort, not a failed render', async () => {
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === 'stage_source') return 'source-y'
      throw 'render cancelled'
    })
    const error = await tauriBackend.process([new File(['video'], 'clip.mp4')], { effect: 'bloom', preview: true })
      .then(() => null, (reason: unknown) => reason)
    expect((error as DOMException | null)?.name).toBe('AbortError')
  })
})
