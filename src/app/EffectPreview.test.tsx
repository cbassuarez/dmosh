// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import EffectPreview from './EffectPreview'
import { attachComparisonNote, attachRenderReference } from '../mosh/renderArtifacts'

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

function loadPending(container: HTMLElement) {
  const pending = container.querySelector('[data-preview-pair][aria-hidden="true"]')!
  for (const video of pending.querySelectorAll('video')) {
    Object.defineProperty(video, 'readyState', { configurable: true, value: 2 })
    Object.defineProperty(video, 'duration', { configurable: true, value: 8 })
    fireEvent.loadedData(video)
  }
}

function shownResult(container: HTMLElement) {
  return container.querySelector('[data-preview-pair]:not([aria-hidden]) video[aria-label="Preview video"]') as HTMLVideoElement | null
}

beforeEach(() => {
  vi.useFakeTimers()
  mocks.process.mockReset()
  mocks.process.mockResolvedValue(finished)
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  let id = 0
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => `blob:preview-${++id}`)
    static revokeObjectURL = vi.fn()
  })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('effect preview requests', () => {
  it('plays real opening frames during inspection, then swaps to the full preview when decoded', async () => {
    const options = { ...props, effect: 'bloom' as const, trim: undefined, range: undefined, allowOpeningSample: true }
    const view = render(<EffectPreview {...options} preparingSource enabled={false} />)
    expect(mocks.process).toHaveBeenCalledOnce()
    expect(mocks.process.mock.calls[0][1]).toMatchObject({ effect: 'bloom', preview: true, trim: { start: 0, end: 0.75 } })
    await advance(0)
    loadPending(view.container)
    const first = shownResult(view.container)
    expect(first).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('Opening frames')
    view.rerender(<EffectPreview {...options} frameRange={{ in: 0, out: 250 }} />)
    await advance()
    expect(mocks.process.mock.calls[1][1].trim).toBeUndefined()
    expect(shownResult(view.container)).toBe(first)
    loadPending(view.container)
    expect(shownResult(view.container)).not.toBe(first)
    expect(screen.queryByText(/Opening frames/)).toBeNull()
  })

  it('waits for the full clip when the effect depends on later frames', async () => {
    render(<EffectPreview {...props} trim={undefined} range={undefined} effect="reverse" allowOpeningSample preparingSource enabled={false} />)
    await advance()
    expect(mocks.process).not.toHaveBeenCalled()
  })
  it('reports source preparation, render progress and decode before the preview is ready', async () => {
    const onLifecycleChange = vi.fn()
    let finish!: (blob: Blob) => void
    mocks.process.mockImplementationOnce((_inputs, _options, report) => {
      report(0.42, 'Transcoding')
      return new Promise<Blob>((resolve) => { finish = resolve })
    })
    const view = render(<EffectPreview {...props} enabled={false} preparingSource onLifecycleChange={onLifecycleChange} />)
    expect(screen.getByRole('status').textContent).toBe('Preparing clip')
    expect(onLifecycleChange.mock.lastCall?.[0]).toMatchObject({ status: 'idle' })
    expect(mocks.process).not.toHaveBeenCalled()

    view.rerender(<EffectPreview {...props} onLifecycleChange={onLifecycleChange} />)
    expect(screen.getByRole('status').textContent).toBe('Preparing preview')
    expect(onLifecycleChange.mock.lastCall?.[0]).toMatchObject({ status: 'working', phase: 'preparing preview' })
    await advance()
    expect(onLifecycleChange.mock.lastCall?.[0]).toMatchObject({ status: 'working', progress: 0.42, phase: 'transcoding' })
    await act(async () => { finish(finished) })
    expect(screen.getByRole('status').textContent).toBe('Preparing preview')
    expect(onLifecycleChange.mock.lastCall?.[0]).toMatchObject({ status: 'working', phase: 'loading preview' })
    loadPending(view.container)
    expect(screen.queryByRole('status')).toBeNull()
    expect(onLifecycleChange.mock.lastCall?.[0]).toMatchObject({ status: 'done' })
  })

  it('shows a placeholder until the first effect-only result, then retains it through display toggles and replacement', async () => {
    const view = render(<EffectPreview {...props} comparisonEnabled={false} />)
    expect(screen.queryByLabelText('Original preview')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('Preparing preview')
    expect(screen.getByRole('button', { name: 'Pause preview' })).toHaveProperty('disabled', true)
    await advance()
    const pending = view.container.querySelector('[data-preview-pair][aria-hidden="true"]')!
    const result = pending.querySelector<HTMLVideoElement>('video[aria-label="Preview video"]')!
    // The processed frame is usable even if its hidden reference is still decoding.
    Object.defineProperty(result, 'readyState', { configurable: true, value: 2 })
    fireEvent.loadedData(result)
    expect(shownResult(view.container)).toBe(result)
    expect(result.classList.contains('preview-comparison-result')).toBe(false)
    expect(screen.queryByRole('slider', { name: 'Original and preview split' })).toBeNull()

    view.rerender(<EffectPreview {...props} />)
    expect(shownResult(view.container)).toBe(result)
    expect(screen.getByLabelText('Original preview')).toBeTruthy()
    expect(screen.getByRole('slider', { name: 'Original and preview split' })).toBeTruthy()
    expect(mocks.process).toHaveBeenCalledOnce()

    view.rerender(<EffectPreview {...props} intensity={0.9} comparisonEnabled={false} />)
    expect(shownResult(view.container)).toBe(result)
    expect(screen.queryByLabelText('Original preview')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('showing previous result')
    await advance()
    expect(shownResult(view.container)).toBe(result)
    loadPending(view.container)
    expect(shownResult(view.container)?.src).toBe('blob:preview-3')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('starts the first preview immediately and coalesces subsequent slider edits', async () => {
    const view = render(<EffectPreview {...props} />)
    await advance(0)
    expect(mocks.process).toHaveBeenCalledOnce()
    loadPending(view.container)
    view.rerender(<EffectPreview {...props} intensity={0.8} />)
    await advance(50)
    view.rerender(<EffectPreview {...props} intensity={0.9} />)
    await advance(120)
    expect(mocks.process).toHaveBeenCalledTimes(2)
    expect(mocks.process.mock.calls[1][1]).toMatchObject({ intensity: 0.9, compression: 8, preview: true, trim: { start: 4, end: 6 }, maxDimension: 360, keepAudio: false })
    loadPending(view.container)
    expect(shownResult(view.container)?.src).toBe('blob:preview-3')
  })

  it('invalidates a completed preview when compression changes without altering effect amount', async () => {
    const view = render(<EffectPreview {...props} />)
    await advance()
    loadPending(view.container)
    view.rerender(<EffectPreview {...props} compression={6} />)
    await advance()
    expect(mocks.process).toHaveBeenCalledTimes(2)
    expect(mocks.process.mock.calls.map((call) => call[1])).toEqual([
      expect.objectContaining({ intensity: 0.7, compression: 8 }),
      expect.objectContaining({ intensity: 0.7, compression: 6 }),
    ])
    loadPending(view.container)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview-1')
    expect(shownResult(view.container)?.src).toBe('blob:preview-3')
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
    expect(URL.createObjectURL).toHaveBeenCalledTimes(2)
    await act(async () => { finishOld(finished) })
    expect(URL.createObjectURL).toHaveBeenCalledTimes(2)
    view.unmount()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview-1')
  })

  it('keeps the last matched pair through queued work, decoding and failure', async () => {
    const view = render(<EffectPreview {...props} />)
    await advance()
    loadPending(view.container)
    const result = shownResult(view.container)
    const reference = view.container.querySelector('[data-preview-pair]:not([aria-hidden]) video[aria-label="Original preview"]') as HTMLVideoElement
    let finish!: (blob: Blob) => void
    mocks.process.mockReturnValueOnce(new Promise<Blob>((resolve) => { finish = resolve }))
    const replacement = new File(['different footage'], 'other.mp4', { type: 'video/mp4' })
    view.rerender(<EffectPreview {...props} clipA={replacement} sourceUrl="blob:other-source" trim={{ start: 10, end: 14 }} />)
    expect(shownResult(view.container)).toBe(result)
    expect(reference.src).toBe('blob:preview-2')
    expect(screen.getByRole('status').textContent).toContain('showing previous result')
    await advance()
    await act(async () => { finish(finished) })
    expect(shownResult(view.container)).toBe(result)
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith('blob:preview-1')
    loadPending(view.container)
    expect(shownResult(view.container)?.src).toBe('blob:preview-3')
    expect(URL.createObjectURL).toHaveBeenNthCalledWith(4, replacement)
    mocks.process.mockRejectedValueOnce(new Error('Render failed'))
    view.rerender(<EffectPreview {...props} clipA={replacement} sourceUrl="blob:other-source" trim={{ start: 10, end: 14 }} intensity={0.9} />)
    await advance()
    expect(shownResult(view.container)?.src).toBe('blob:preview-3')
    expect(screen.getByRole('alert').textContent).toContain('showing previous result')
  })

  it('keeps its completed pair while hidden and reuses it on return', async () => {
    const view = render(<EffectPreview {...props} />)
    await advance()
    loadPending(view.container)
    view.rerender(<EffectPreview {...props} active={false} />)
    await advance(10000)
    view.rerender(<EffectPreview {...props} active />)
    await advance()
    expect(mocks.process).toHaveBeenCalledOnce()
    expect(shownResult(view.container)?.src).toBe('blob:preview-1')
  })

  it('uses the matched reference artifact without reapplying source trim', async () => {
    const reference = new Blob(['matched clean frames'])
    const result = attachRenderReference(new Blob(['processed frames']), reference)
    mocks.process.mockResolvedValueOnce(result)
    const view = render(<EffectPreview {...props} seekTime={4} />)
    await advance()
    expect(URL.createObjectURL).toHaveBeenNthCalledWith(2, reference)
    loadPending(view.container)
    const original = screen.getByLabelText('Original preview') as HTMLVideoElement
    fireEvent.loadedMetadata(original)
    expect(original.currentTime).toBe(0)
    expect((screen.getByLabelText('Preview video') as HTMLVideoElement).currentTime).toBe(0)
    expect(screen.queryByText('Equal elapsed time. Original holds its last frame.')).toBeNull()
  })

  it('retains the last good pair if replacement media fails to decode, and allows retry', async () => {
    const view = render(<EffectPreview {...props} />)
    await advance()
    loadPending(view.container)
    view.rerender(<EffectPreview {...props} intensity={0.9} />)
    await advance()
    const pending = view.container.querySelector('[data-preview-pair][aria-hidden="true"]')!
    fireEvent.error(pending.querySelector('video')!)
    expect(shownResult(view.container)?.src).toBe('blob:preview-1')
    expect(screen.getByRole('alert').textContent).toContain('Could not load')
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview-3')
    fireEvent.click(screen.getByRole('button', { name: 'Retry preview' }))
    await advance()
    loadPending(view.container)
    expect(shownResult(view.container)?.src).toBe('blob:preview-5')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keys tracked masks by identity without serializing their pixel frames', async () => {
    const serializeFrames = vi.fn(() => ['encoded pixels'])
    const frames = Object.assign(['encoded pixels'], { toJSON: serializeFrames })
    const mask = { kind: 'subject' as const, width: 512, height: 512, frames }
    const view = render(<EffectPreview {...props} mask={mask} />)
    await advance()
    loadPending(view.container)
    expect(mocks.process.mock.calls[0][1].mask).toBe(mask)
    view.rerender(<EffectPreview {...props} mask={mask} compression={6} />)
    await advance()
    loadPending(view.container)
    expect(mocks.process.mock.calls[1][1].mask).toBe(mask)
    view.rerender(<EffectPreview {...props} mask={mask} compression={6} active={false} />)
    view.rerender(<EffectPreview {...props} mask={mask} compression={6} active />)
    await advance()
    expect(mocks.process).toHaveBeenCalledTimes(2)
    const inverted = { ...mask, invert: true }
    view.rerender(<EffectPreview {...props} mask={inverted} compression={6} />)
    await advance()
    expect(mocks.process.mock.calls[2][1].mask).toBe(inverted)
    expect(serializeFrames).not.toHaveBeenCalled()
    const key = view.container.querySelector('[data-preview-pair][aria-hidden="true"]')!.getAttribute('data-preview-pair')!
    expect(JSON.parse(key).mask).toMatchObject({ identity: expect.any(Number), invert: true })
    expect(key).not.toContain('encoded pixels')
  })

  it('shows an unavailable transition comparison as processed video without an A-only wipe', async () => {
    const note = 'Original comparison unavailable for clips with different frame clocks. Preview timing is unchanged.'
    mocks.process.mockResolvedValueOnce(attachComparisonNote(new Blob(['mixed-clock transition']), note))
    const view = render(<EffectPreview {...props} effect="transition" clipB={new File(['clip b'], 'b.mp4')} />)
    expect(screen.getByText('Original A')).toBeTruthy()
    await advance()
    expect(shownResult(view.container)).toBeNull()
    const pending = view.container.querySelector('[data-preview-pair][aria-hidden="true"]')!
    expect(pending.querySelectorAll('video')).toHaveLength(1)
    loadPending(view.container)
    expect(shownResult(view.container)?.src).toBe('blob:preview-1')
    expect(screen.queryByLabelText('Original preview')).toBeNull()
    expect(screen.queryByRole('slider', { name: 'Original and preview split' })).toBeNull()
    expect(screen.getByText(note)).toBeTruthy()
    expect(URL.createObjectURL).toHaveBeenCalledOnce()
    expect(shownResult(view.container)?.classList.contains('preview-comparison-result')).toBe(false)
  })
})
