// @vitest-environment jsdom
import { Profiler } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PreviewComparison, { TransportSurface, type PreviewPair } from './PreviewComparison'

const inspectTimeline = vi.hoisted(() => vi.fn())
vi.mock('../mosh/frameTimeline', () => ({ inspectFrameTimeline: inspectTimeline }))

const pair: PreviewPair = { key: 'first', referenceUrl: 'blob:original', resultUrl: 'blob:result', matchedReference: true, aspectRatio: 16 / 9 }
let nextFrame: FrameRequestCallback

function load(video: HTMLVideoElement, duration = 6, width = 360, height = 202) {
  Object.defineProperties(video, {
    readyState: { configurable: true, value: 2 },
    duration: { configurable: true, value: duration },
    videoWidth: { configurable: true, value: width },
    videoHeight: { configurable: true, value: height },
  })
  fireEvent.loadedMetadata(video)
  fireEvent.loadedData(video)
}

beforeEach(() => {
  const running = new WeakSet<HTMLMediaElement>()
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) { return !running.has(this) })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) { running.add(this); return Promise.resolve() })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) { running.delete(this) })
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { nextFrame = callback; return 1 }))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360, toJSON: () => ({}) })
})
afterEach(() => { cleanup(); vi.useRealTimers(); inspectTimeline.mockReset(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('preview comparison', () => {
  it('identifies a short opening even with original comparison switched off', () => {
    const view = render(<PreviewComparison pair={pair} comparisonEnabled={false} resultLabel="Opening preview" />)
    expect(screen.getByText('Opening preview')).toBeTruthy()
    expect(screen.queryByText('Original')).toBeNull()
    view.rerender(<PreviewComparison pair={pair} comparisonEnabled={false} />)
    expect(screen.queryByText('Opening preview')).toBeNull()
  })

  it('exposes both split endpoints without changing the shared video geometry', () => {
    const view = render(<PreviewComparison pair={pair} />)
    const stage = view.container.querySelector('.preview-comparison-stage') as HTMLDivElement
    const split = screen.getByRole('slider', { name: 'Original and preview split' })
    expect(parseFloat(stage.style.width)).toBe(640)
    expect(stage.style.height).toBe('360px')
    expect(stage.contains(screen.getByRole('group', { name: 'Preview transport' }))).toBe(true)
    load(screen.getByLabelText('Preview video'), 6, 360, 202)
    load(screen.getByLabelText('Original preview'), 6, 1920, 1080)
    fireEvent.change(split, { target: { value: '0' } })
    expect(split.getAttribute('aria-valuetext')).toBe('0% original, 100% preview')
    expect(stage.style.getPropertyValue('--preview-split')).toBe('0%')
    fireEvent.change(split, { target: { value: '100' } })
    expect(split.getAttribute('aria-valuetext')).toBe('100% original, 0% preview')
    expect(parseFloat(stage.style.width)).toBe(640)
    expect(stage.style.height).toBe('360px')
    expect(screen.getByLabelText('Original preview').className).toContain('preview-comparison-video')
    expect(screen.getByLabelText('Preview video').className).toContain('preview-comparison-video')
  })

  it('keeps a replacement hidden until both videos have decoded', () => {
    const ready = vi.fn()
    const pending = { ...pair, key: 'next', referenceUrl: 'blob:next-original', resultUrl: 'blob:next-result' }
    const view = render(<PreviewComparison pair={pair} pendingPair={pending} onReady={ready} />)
    const layer = view.container.querySelector('[data-preview-pair="next"]') as HTMLDivElement
    const videos = layer.querySelectorAll('video')
    expect(layer.style.visibility).toBe('hidden')
    load(videos[0])
    expect(ready).not.toHaveBeenCalled()
    load(videos[1])
    expect(ready).toHaveBeenCalledExactlyOnceWith('next', expect.any(Object))
    view.rerender(<PreviewComparison pair={pending} onReady={ready} />)
    expect(view.container.querySelector('[data-preview-pair="next"] video')).toBe(videos[0])
    expect(layer.style.visibility).toBe('visible')
  })

  it('scrubs both videos with one output clock and holds an elapsed-time reference at its trim end', () => {
    render(<PreviewComparison pair={{ ...pair, referenceTrim: { start: 4, end: 6 }, matchedReference: false }} />)
    const reference = screen.getByLabelText('Original preview') as HTMLVideoElement
    const result = screen.getByLabelText('Preview video') as HTMLVideoElement
    load(reference, 12)
    load(result, 8)
    act(() => nextFrame(100))
    fireEvent.change(screen.getByRole('slider', { name: 'Preview position' }), { target: { value: '3' } })
    expect(result.currentTime).toBe(3)
    expect(reference.currentTime).toBeCloseTo(5.999)
    const button = screen.getByRole('button', { name: 'Pause preview' })
    const glyph = button.querySelector('.play-pause')!
    const halves = Array.from(glyph.children)
    expect(glyph.getAttribute('data-playing')).toBe('true')
    fireEvent.click(button)
    expect(screen.getByRole('button', { name: 'Play preview' })).toBe(button)
    expect(glyph.getAttribute('data-playing')).toBe('false')
    expect(glyph.children.length).toBe(2)
    halves.forEach((half, index) => expect(glyph.children[index]).toBe(half))
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
  })

  it('paints the real output clock on consecutive frames without rerendering the viewer', () => {
    const commits = vi.fn()
    render(<Profiler id="viewer" onRender={commits}><PreviewComparison pair={pair} /></Profiler>)
    const result = screen.getByLabelText('Preview video') as HTMLVideoElement
    const reference = screen.getByLabelText('Original preview') as HTMLVideoElement
    load(result)
    load(reference)
    commits.mockClear()
    const position = screen.getByRole('slider', { name: 'Preview position' }) as HTMLInputElement
    for (const time of [0.017, 0.034, 0.05]) {
      result.currentTime = time
      act(() => nextFrame(time * 1000))
      expect(position.valueAsNumber).toBe(time)
      expect(parseFloat(position.parentElement!.style.getPropertyValue('--seek-position'))).toBeCloseTo(time / 6 * 100)
    }
    expect(position.getAttribute('aria-valuetext')).toBe('0:00.05 of 0:06.00')
    expect(commits).not.toHaveBeenCalled()
  })

  it('captures only primary pointer drags and stops changing the split after cancellation', () => {
    vi.stubGlobal('PointerEvent', class extends MouseEvent {
      pointerId: number
      pointerType: string
      isPrimary: boolean
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init)
        this.pointerId = init.pointerId ?? 1
        this.pointerType = init.pointerType ?? 'touch'
        this.isPrimary = init.isPrimary ?? true
      }
    })
    render(<PreviewComparison pair={pair} />)
    const split = screen.getByRole('slider', { name: 'Original and preview split' })
    const capture = vi.fn()
    Object.defineProperty(split, 'setPointerCapture', { value: capture })
    fireEvent.pointerDown(split, { pointerId: 4, isPrimary: true, clientX: 160 })
    expect(capture).toHaveBeenCalledWith(4)
    expect(split.getAttribute('aria-valuetext')).toBe('25% original, 75% preview')
    expect(document.activeElement).toBe(split)
    fireEvent.pointerMove(split, { pointerId: 4, clientX: 480 })
    expect(split.getAttribute('aria-valuetext')).toBe('75% original, 25% preview')
    fireEvent.pointerCancel(split, { pointerId: 4 })
    fireEvent.pointerMove(split, { pointerId: 4, clientX: 640 })
    expect(split.getAttribute('aria-valuetext')).toBe('75% original, 25% preview')
  })

  it('reveals touch transport through a held drag and dismisses it after release', () => {
    vi.useFakeTimers()
    const down = vi.fn()
    const { container } = render(<TransportSurface onPointerDownCapture={down} className="kept" />)
    const surface = container.firstElementChild!
    const send = (event: string) => {
      const gesture = new Event(event, { bubbles: true })
      Object.defineProperty(gesture, 'pointerType', { value: 'touch' })
      fireEvent(surface, gesture)
    }
    expect(surface.classList.contains('kept')).toBe(true)
    expect(surface.hasAttribute('data-touch-transport')).toBe(false)
    send('pointerdown')
    expect(down).toHaveBeenCalledOnce()
    act(() => vi.advanceTimersByTime(5000))
    expect(surface.hasAttribute('data-touch-transport')).toBe(true)
    send('pointerup')
    act(() => vi.advanceTimersByTime(2600))
    expect(surface.hasAttribute('data-touch-transport')).toBe(false)
  })

  it('steps from output timestamps only on demand, including variable durations and the clip boundaries', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('video'))
    vi.stubGlobal('fetch', fetch)
    inspectTimeline.mockResolvedValue({ timestamps: [0, 0.02, 0.17, 0.42], endTime: 0.6, startTime: 0.05 })
    render(<PreviewComparison pair={pair} />)
    const result = screen.getByLabelText('Preview video') as HTMLVideoElement
    const reference = screen.getByLabelText('Original preview') as HTMLVideoElement
    load(result)
    load(reference)
    result.currentTime = 0.07
    expect(fetch).not.toHaveBeenCalled()
    const move = async (name: string) => { await act(async () => fireEvent.click(screen.getByRole('button', { name }))) }
    await move('Next frame')
    expect(fetch.mock.calls[0][0]).toBe('blob:result')
    expect(screen.getByRole('button', { name: 'Play preview' })).toBeTruthy()
    await waitFor(() => expect(result.currentTime).toBeCloseTo(0.22, 4))
    expect(reference.currentTime).toBe(result.currentTime)
    await move('Next frame')
    await move('Next frame')
    expect(result.currentTime).toBeCloseTo(0.47, 4)
    await move('Previous frame')
    await move('Previous frame')
    await move('Previous frame')
    await move('Previous frame')
    expect(result.currentTime).toBeCloseTo(0.05, 4)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(inspectTimeline).toHaveBeenCalledTimes(1)
  })

  it('does not apply a delayed step over a new scrub position', async () => {
    let finish!: (value: Response) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { finish = resolve })))
    inspectTimeline.mockResolvedValue({ timestamps: [0, 0.1], endTime: 0.2 })
    render(<PreviewComparison pair={pair} />)
    const result = screen.getByLabelText('Preview video') as HTMLVideoElement
    load(result)
    load(screen.getByLabelText('Original preview'))
    act(() => nextFrame(100))
    fireEvent.click(screen.getByRole('button', { name: 'Next frame' }))
    fireEvent.change(screen.getByRole('slider', { name: 'Preview position' }), { target: { value: '1.5' } })
    await act(async () => finish(new Response('video')))
    expect(result.currentTime).toBe(1.5)
  })

  it('applies a requested source inspection seek even when metadata arrives later', () => {
    render(<PreviewComparison pair={{ ...pair, resultUrl: undefined, referenceTrim: { start: 4, end: 9 } }} seekTime={2} />)
    const reference = screen.getByLabelText('Original preview') as HTMLVideoElement
    load(reference, 12)
    expect(reference.currentTime).toBe(6)
    expect(screen.getByRole('button', { name: 'Play preview' })).toBeTruthy()
  })

  it('preserves the processed playback clock and resyncs the reference when restoring comparison', () => {
    const view = render(<PreviewComparison pair={pair} seekTime={1} />)
    const result = screen.getByLabelText('Preview video') as HTMLVideoElement
    const original = screen.getByLabelText('Original preview') as HTMLVideoElement
    load(result)
    load(original)
    result.currentTime = 3
    view.rerender(<PreviewComparison pair={pair} seekTime={1} comparisonEnabled={false} />)
    expect(screen.getByLabelText('Preview video')).toBe(result)
    expect(result.currentTime).toBe(3)
    expect(original.style.display).toBe('none')
    expect(screen.queryByRole('slider', { name: 'Original and preview split' })).toBeNull()
    result.currentTime = 4
    view.rerender(<PreviewComparison pair={pair} seekTime={1} />)
    expect(result.currentTime).toBe(4)
    expect(original.currentTime).toBe(4)
    expect(original.style.display).toBe('')
    expect(screen.getByRole('slider', { name: 'Original and preview split' })).toBeTruthy()
  })

  it('promotes a processed-only replacement after its result decodes and keeps normal transport', () => {
    const ready = vi.fn()
    const pending: PreviewPair = { key: 'unavailable', referenceUrl: '', resultUrl: 'blob:processed-only', comparisonNote: 'Original comparison unavailable.' }
    const view = render(<PreviewComparison pair={pair} pendingPair={pending} onReady={ready} />)
    expect(screen.getByRole('slider', { name: 'Original and preview split' })).toBeTruthy()
    const layer = view.container.querySelector('[data-preview-pair="unavailable"]') as HTMLDivElement
    const result = layer.querySelector('video')!
    expect(layer.querySelectorAll('video')).toHaveLength(1)
    expect(layer.style.visibility).toBe('hidden')
    load(result, 8)
    expect(ready).toHaveBeenCalledExactlyOnceWith('unavailable', expect.any(Object))
    view.rerender(<PreviewComparison pair={pending} onReady={ready} />)
    expect(screen.queryByLabelText('Original preview')).toBeNull()
    expect(screen.queryByRole('slider', { name: 'Original and preview split' })).toBeNull()
    expect(view.container.querySelector('.preview-comparison-divider')).toBeNull()
    expect(view.container.querySelector('.preview-comparison-labels')).toBeNull()
    expect(result.classList.contains('preview-comparison-result')).toBe(false)
    act(() => nextFrame(100))
    fireEvent.change(screen.getByRole('slider', { name: 'Preview position' }), { target: { value: '3' } })
    expect(result.currentTime).toBe(3)
    fireEvent.click(screen.getByRole('button', { name: 'Pause preview' }))
    expect(screen.getByRole('button', { name: 'Play preview' })).toBeTruthy()
  })
})
