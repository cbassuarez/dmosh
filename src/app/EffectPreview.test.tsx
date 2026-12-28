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
  it('labels only the opening, keeps it playable for the same recipe, then replaces it with the full preview', async () => {
    const settled = vi.fn()
    const base = { ...props, range: undefined, trim: undefined, opening: { start: 0, end: 1 }, onOpeningSettled: settled }
    const view = render(<EffectPreview {...base} preparingSource />)
    await advance()
    const stage = view.container.querySelector('.preview-comparison-stage') as HTMLElement
    expect(stage.dataset.busy).toBeUndefined()
    expect(mocks.process.mock.lastCall?.[1].trim).toEqual(base.opening)
    loadPending(view.container)
    expect(settled).toHaveBeenCalledOnce()
    expect(screen.getByLabelText('Opening preview video')).toBeTruthy()
    view.rerender(<EffectPreview {...base} frameRange={{ in: 0, out: 6229 }} />)
    await advance()
    expect(stage.dataset.busy).toBeUndefined()
    expect(mocks.process.mock.lastCall?.[1].trim).toBeUndefined()
    expect(mocks.process.mock.lastCall?.[1].frameRange.out).toBe(6229)
    loadPending(view.container)
    expect(screen.queryByLabelText('Opening preview video')).toBeNull()
    expect(shownResult(view.container)).toBeTruthy()
    expect(mocks.process).toHaveBeenCalledTimes(2)
  })

  it('seeks the full original after an early Section edit without rendering an unverified selection', async () => {
    const base = { ...props, range: undefined, trim: undefined, comparisonEnabled: false }
    const view = render(<EffectPreview {...base} preparingSource opening={{ start: 0, end: 1 }} />)
    await advance()
    loadPending(view.container)
    expect(screen.getByLabelText('Opening preview video')).toBeTruthy()
    view.rerender(<EffectPreview {...base} preparingSource enabled={false} seekTime={9.3} />)
    await advance()
    const source = screen.getByLabelText('Original preview') as HTMLVideoElement
    expect(source.src).toBe(props.sourceUrl)
    Object.defineProperty(source, 'duration', { configurable: true, value: 14 })
    fireEvent.loadedMetadata(source)
    expect(source.currentTime).toBeCloseTo(9.3)
    expect(screen.queryByLabelText('Opening preview video')).toBeNull()
    expect(view.container.querySelector('.preview-comparison-stage')?.getAttribute('data-busy')).toBeNull()
    expect(mocks.process).toHaveBeenCalledOnce()
    view.rerender(<EffectPreview {...base} frameRange={{ in: 103, out: 245 }} seekTime={9.3} />)
    await advance()
    expect(mocks.process).toHaveBeenCalledTimes(2)
    expect(mocks.process.mock.lastCall?.[1].frameRange).toEqual({ in: 103, out: 245 })
    expect(shownResult(view.container)).toBeNull()
    loadPending(view.container)
    expect(shownResult(view.container)).toBeTruthy()
    expect(screen.queryByLabelText('Original preview')).toBeNull()
  })

  it('restores a decoded pair with fresh URLs and waits for both layers without rendering again', async () => {
    const original = new Blob(['clean'])
    const result = attachRenderReference(new Blob(['effect']), original)
    mocks.process.mockResolvedValueOnce(result)
    const view = render(<EffectPreview {...props} />)
    await advance()
    loadPending(view.container)
    view.rerender(<EffectPreview {...props} intensity={0.9} />)
    await advance()
    loadPending(view.container)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview-1')
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview-2')

    view.rerender(<EffectPreview {...props} />)
    await advance(0)
    expect(mocks.process).toHaveBeenCalledTimes(2)
    expect(URL.createObjectURL).toHaveBeenNthCalledWith(5, result)
    expect(URL.createObjectURL).toHaveBeenNthCalledWith(6, original)
    expect(shownResult(view.container)?.src).toBe('blob:preview-3')
    loadPending(view.container)
    expect(shownResult(view.container)?.src).toBe('blob:preview-5')
    expect(screen.getByLabelText('Original preview')).toHaveProperty('src', 'blob:preview-6')
    view.unmount()
    for (let i = 1; i <= 6; i++) expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview-' + i)
  })

  it('bounds recent previews by recency and the combined size of each result and its reference', async () => {
    const view = render(<EffectPreview {...props} />)
    const show = async (compression: number) => {
      view.rerender(<EffectPreview {...props} compression={compression} />)
      await advance()
      loadPending(view.container)
    }
    await show(8)
    await show(6)
    await show(8)
    await show(7)
    await show(8)
    expect(mocks.process).toHaveBeenCalledTimes(3)
    await show(6)
    expect(mocks.process).toHaveBeenCalledTimes(4)

    // Both layers separately fit, but retaining the pair would exceed 8 MiB.
    const reference = new Blob([new Uint8Array(8 * 1024 * 1024)])
    mocks.process.mockResolvedValueOnce(attachRenderReference(new Blob(['result']), reference))
    await show(9)
    await show(8)
    await show(9)
    expect(mocks.process.mock.calls.map(([, options]) => options.compression)).toEqual([8, 6, 7, 6, 9, 9])
  })

  it('drops the recent entries on replacement of either source, even with identical names', async () => {
    const first = new File(['A'], 'same.mp4')
    const second = new File(['B'], 'same.mp4')
    const view = render(<EffectPreview {...props} effect="transition" clipA={first} clipB={second} />)
    for (const [clipA, clipB] of [[first, second], [first, first], [first, second], [second, second], [first, second]]) {
      view.rerender(<EffectPreview {...props} effect="transition" clipA={clipA} clipB={clipB} />)
      await advance()
      loadPending(view.container)
    }
    expect(mocks.process).toHaveBeenCalledTimes(5)
  })

  it('discards a superseded candidate before decode and invalidates a cached pair on media error', async () => {
    const view = render(<EffectPreview {...props} />)
    await advance()
    view.rerender(<EffectPreview {...props} effect="shuffle" />)
    await advance()
    loadPending(view.container)
    view.rerender(<EffectPreview {...props} />)
    await advance()
    expect(mocks.process).toHaveBeenCalledTimes(3)
    loadPending(view.container)
    view.rerender(<EffectPreview {...props} effect="shuffle" />)
    await advance()
    expect(mocks.process).toHaveBeenCalledTimes(3)
    fireEvent.error(view.container.querySelector('[data-preview-pair][aria-hidden="true"] video')!)
    expect(shownResult(view.container)?.src).toBe('blob:preview-5')
    fireEvent.click(screen.getByRole('button', { name: 'Retry preview' }))
    await advance()
    expect(mocks.process).toHaveBeenCalledTimes(4)
    loadPending(view.container)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('allows a fresh render after the visible preview fails during playback', async () => {
    const view = render(<EffectPreview {...props} />)
    await advance()
    loadPending(view.container)
    fireEvent.error(shownResult(view.container)!)
    fireEvent.click(screen.getByRole('button', { name: 'Retry preview' }))
    await advance()
    expect(mocks.process).toHaveBeenCalledTimes(2)
    loadPending(view.container)
    expect(shownResult(view.container)?.src).toBe('blob:preview-3')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps the native render path independent of web preview caching', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {})
    const view = render(<EffectPreview {...props} />)
    for (const effect of ['bloom', 'shuffle', 'bloom'] as const) {
      view.rerender(<EffectPreview {...props} effect={effect} />)
      await advance()
      loadPending(view.container)
    }
    expect(mocks.process).toHaveBeenCalledTimes(3)
  })

  it('renders nothing while the source is being read and holds the source dimmed', async () => {
    const view = render(<EffectPreview {...props} trim={undefined} range={undefined} effect="bloom" preparingSource enabled={false} />)
    await advance()
    expect(mocks.process).not.toHaveBeenCalled()
    const stage = view.container.querySelector('.preview-comparison-stage') as HTMLElement
    expect(stage.dataset.busy).toBe('true')
    expect(stage.querySelector('.effect-preview-activity')).toBeNull()
    expect(view.container.querySelector('.preview-transport-clock')?.getAttribute('data-time')).toBe('–:––.–– / –:––.––')
  })

  it('never shows a previous effect\'s length or keeps playing it while the next effect renders', async () => {
    const view = render(<EffectPreview {...props} />)
    await advance()
    loadPending(view.container)
    const stage = view.container.querySelector('.preview-comparison-stage') as HTMLElement
    expect(stage.dataset.busy).toBeUndefined()
    const shown = shownResult(view.container)!
    const pause = vi.mocked(HTMLMediaElement.prototype.pause)
    pause.mockClear()
    mocks.process.mockReturnValueOnce(new Promise<Blob>(() => {}))
    view.rerender(<EffectPreview {...props} effect="shuffle" />)
    expect(shownResult(view.container)).toBe(shown)
    expect(stage.dataset.busy).toBe('true')
    expect(pause.mock.contexts).toContain(shown)
    expect(view.container.querySelector('.preview-transport-clock')?.getAttribute('data-time')).toBe('–:––.–– / –:––.––')
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByRole('slider', { name: 'Preview position' })).toHaveProperty('disabled', true)
  })

  it('reports the decoded preview length, and none while a newer one renders', async () => {
    const onPreviewLength = vi.fn()
    const view = render(<EffectPreview {...props} onPreviewLength={onPreviewLength} />)
    await advance()
    loadPending(view.container)
    expect(onPreviewLength).toHaveBeenLastCalledWith(8)
    mocks.process.mockReturnValueOnce(new Promise<Blob>(() => {}))
    view.rerender(<EffectPreview {...props} effect="shuffle" onPreviewLength={onPreviewLength} />)
    expect(onPreviewLength).toHaveBeenLastCalledWith(null)
  })

  it('reports rendering and decode to the editor without a second loading status over the video', async () => {
    const onLifecycleChange = vi.fn()
    let finish!: (blob: Blob) => void
    mocks.process.mockImplementationOnce((_inputs, _options, report) => {
      report(0.42, 'Transcoding')
      return new Promise<Blob>((resolve) => { finish = resolve })
    })
    const view = render(<EffectPreview {...props} enabled={false} preparingSource onLifecycleChange={onLifecycleChange} />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(onLifecycleChange.mock.lastCall?.[0]).toMatchObject({ status: 'idle' })
    expect(mocks.process).not.toHaveBeenCalled()

    view.rerender(<EffectPreview {...props} onLifecycleChange={onLifecycleChange} />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(onLifecycleChange.mock.lastCall?.[0]).toMatchObject({ status: 'working', phase: 'preparing preview' })
    await advance()
    expect(onLifecycleChange.mock.lastCall?.[0]).toMatchObject({ status: 'working', progress: 0.42, phase: 'transcoding' })
    await act(async () => { finish(finished) })
    expect(screen.queryByRole('status')).toBeNull()
    expect(onLifecycleChange.mock.lastCall?.[0]).toMatchObject({ status: 'working', phase: 'loading preview' })
    loadPending(view.container)
    expect(screen.queryByRole('status')).toBeNull()
    expect(onLifecycleChange.mock.lastCall?.[0]).toMatchObject({ status: 'done' })
  })

  it('keeps effect-only transport disabled until decode and retains the result through display toggles and replacement', async () => {
    const view = render(<EffectPreview {...props} comparisonEnabled={false} />)
    expect(screen.queryByLabelText('Original preview')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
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
    expect(screen.queryByRole('status')).toBeNull()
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
    expect(screen.queryByRole('status')).toBeNull()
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
    view.rerender(<EffectPreview {...props} effect="transition" />)
    expect(screen.getByText('Showing previous result.')).toBeTruthy()
    expect(screen.queryByText(note)).toBeNull()
    expect(screen.queryByText(/Load clip B/)).toBeNull()
    view.rerender(<EffectPreview {...props} />)
    expect(screen.queryByText(note)).toBeNull()
    expect(view.container.querySelector('.effect-preview-activity')).toBeNull()
  })
})
