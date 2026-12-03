import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tauriBackend } from './tauriBackend'

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: mocks.invoke,
  Channel: class { onmessage?: (message: unknown) => void },
}))

beforeEach(() => {
  mocks.invoke.mockReset()
  mocks.invoke.mockResolvedValue(new ArrayBuffer(4))
})

describe('native request identity', () => {
  it('passes a source section with exports and keeps export counting enabled by default', async () => {
    const file = new File(['video'], 'phone.mov', { type: 'video/quicktime' })
    const result = await tauriBackend.process([file], {
      effect: 'bloom', keepAudio: true, trim: { start: 4, end: 6 },
    })
    expect(mocks.invoke).toHaveBeenCalledWith('mosh', expect.objectContaining({
      inputA: new Uint8Array(await file.arrayBuffer()), inputB: null, preview: false,
      options: expect.objectContaining({
        effect: 'bloom', compression: null, keepAudio: true, trim: { start: 4, end: 6 }, maxDimension: 1280,
      }),
    }))
    expect(result.type).toBe('video/mp4')
    expect(result.size).toBe(4)
  })

  it('marks automatic previews separately from counted final exports', async () => {
    await tauriBackend.process([new File(['video'], 'phone.mov')], {
      effect: 'shuffle', preview: true, maxDimension: 360, trim: { start: 1, end: 2 },
    })
    expect(mocks.invoke).toHaveBeenCalledWith('mosh', expect.objectContaining({
      preview: true,
      options: expect.objectContaining({ maxDimension: 360, trim: { start: 1, end: 2 } }),
    }))
  })

  it('does not apply a single-source trim to a two-clip transition', async () => {
    await tauriBackend.process([new File(['A'], 'a.mp4'), new File(['B'], 'b.mp4')], {
      effect: 'transition', trim: { start: 1, end: 2 },
    })
    expect(mocks.invoke).toHaveBeenCalledWith('mosh', expect.objectContaining({
      preview: false, options: expect.objectContaining({ trim: null }),
    }))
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
})
