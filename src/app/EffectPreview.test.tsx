// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import EffectPreview from './EffectPreview'

const mocks = vi.hoisted(() => ({ process: vi.fn() }))
vi.mock('../mosh/processQueue', () => ({ processMoshQueued: mocks.process }))

const clip = new File(['phone footage'], 'phone.mov', { type: 'video/quicktime' })
const props = {
  clipA: clip, sourceUrl: 'blob:source', effect: 'bloom' as const,
  intensity: 0.7, compression: 8, range: { start: 0.4, end: 0.6 }, trim: { start: 4, end: 6 },
  repeat: 4, dropI: true, dropP: false, seed: 42,
}
const finished = new Blob(['finished'])

async function advance(ms = 450) {
  await act(async () => { vi.advanceTimersByTime(ms); await Promise.resolve() })
}

beforeEach(() => {
  vi.useFakeTimers()
  mocks.process.mockReset()
  mocks.process.mockResolvedValue(finished)
  let id = 0
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => `blob:preview-${++id}`)
    static revokeObjectURL = vi.fn()
  })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('effect preview requests', () => {
  it('debounces edits into one trimmed preview request', async () => {
    const view = render(<EffectPreview {...props} />)
    await advance(200)
    view.rerender(<EffectPreview {...props} intensity={0.9} />)
    await advance()
    expect(mocks.process).toHaveBeenCalledOnce()
    expect(mocks.process.mock.calls[0][1]).toMatchObject({ intensity: 0.9, compression: 8, preview: true, trim: { start: 4, end: 6 }, maxDimension: 360, keepAudio: false })
    expect(view.container.querySelector('video')?.src).toBe('blob:preview-1')
  })

  it('invalidates a completed preview when compression changes without altering effect amount', async () => {
    const view = render(<EffectPreview {...props} />)
    await advance()
    view.rerender(<EffectPreview {...props} compression={6} />)
    await advance()
    expect(mocks.process).toHaveBeenCalledTimes(2)
    expect(mocks.process.mock.calls.map((call) => call[1])).toEqual([
      expect.objectContaining({ intensity: 0.7, compression: 8 }),
      expect.objectContaining({ intensity: 0.7, compression: 6 }),
    ])
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview-1')
    expect(view.container.querySelector('video')?.src).toBe('blob:preview-2')
  })

  it('does not retry a genuine failure until explicitly asked', async () => {
    mocks.process.mockRejectedValueOnce(new Error('Unsupported phone video'))
    render(<EffectPreview {...props} />)
    await advance()
    expect(screen.getByRole('alert').textContent).toBe('Unsupported phone video')
    await advance(10000)
    expect(mocks.process).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Retry preview' }))
    await advance()
    expect(mocks.process).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('aborts queued work on unmount and never publishes its eventual result', async () => {
    let resolve!: (blob: Blob) => void
    mocks.process.mockReturnValue(new Promise<Blob>((yes) => { resolve = yes }))
    const view = render(<EffectPreview {...props} />)
    await advance()
    const signal = mocks.process.mock.calls[0][3] as AbortSignal
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => { resolve(finished) })
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it('keeps a failed preview stopped when temporarily paused and resumed', async () => {
    mocks.process.mockRejectedValueOnce(new Error('Unsupported phone video'))
    const view = render(<EffectPreview {...props} />)
    await advance()
    view.rerender(<EffectPreview {...props} enabled={false} />)
    view.rerender(<EffectPreview {...props} enabled />)
    await advance(10000)
    expect(mocks.process).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Retry preview' })).toBeTruthy()
  })

  it('pauses during explicit export and resumes only after being enabled', async () => {
    mocks.process.mockReturnValue(new Promise<Blob>(() => {}))
    const view = render(<EffectPreview {...props} />)
    await advance()
    const oldSignal = mocks.process.mock.calls[0][3] as AbortSignal
    view.rerender(<EffectPreview {...props} enabled={false} />)
    expect(oldSignal.aborted).toBe(true)
    await advance(10000)
    expect(mocks.process).toHaveBeenCalledOnce()
    expect(screen.queryByRole('status')).toBeNull()
    view.rerender(<EffectPreview {...props} enabled />)
    await advance()
    expect(mocks.process).toHaveBeenCalledTimes(2)
  })

  it('ignores stale completion when settings change and releases the preview URL on unmount', async () => {
    let finishOld!: (blob: Blob) => void
    mocks.process.mockReturnValueOnce(new Promise<Blob>((yes) => { finishOld = yes })).mockResolvedValueOnce(finished)
    const view = render(<EffectPreview {...props} />)
    await advance()
    view.rerender(<EffectPreview {...props} intensity={0.9} />)
    await advance()
    expect(URL.createObjectURL).toHaveBeenCalledOnce()
    await act(async () => { finishOld(finished) })
    expect(URL.createObjectURL).toHaveBeenCalledOnce()
    view.unmount()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview-1')
  })
})
