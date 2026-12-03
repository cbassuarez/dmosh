// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PreviewComparison, { type PreviewPair } from './PreviewComparison'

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
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { nextFrame = callback; return 1 }))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360, toJSON: () => ({}) })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('preview comparison', () => {
  it('exposes both split endpoints without changing the shared video geometry', () => {
    const view = render(<PreviewComparison pair={pair} />)
    const stage = view.container.querySelector('.preview-comparison-stage') as HTMLDivElement
    const split = screen.getByRole('slider', { name: 'Original and preview split' })
    expect(stage.style.width).toBe('640px')
    expect(stage.style.height).toBe('360px')
    load(screen.getByLabelText('Preview video'), 6, 360, 202)
    load(screen.getByLabelText('Original preview'), 6, 1920, 1080)
    fireEvent.change(split, { target: { value: '0' } })
    expect(split.getAttribute('aria-valuetext')).toBe('0% original, 100% preview')
    expect(stage.style.getPropertyValue('--preview-split')).toBe('0%')
    fireEvent.change(split, { target: { value: '100' } })
    expect(split.getAttribute('aria-valuetext')).toBe('100% original, 0% preview')
    expect(stage.style.width).toBe('640px')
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
    expect(ready).toHaveBeenCalledExactlyOnceWith('next')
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
    fireEvent.click(screen.getByRole('button', { name: 'Pause preview' }))
    expect(screen.getByRole('button', { name: 'Play preview' })).toBeTruthy()
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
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

  it('applies a requested source inspection seek even when metadata arrives later', () => {
    render(<PreviewComparison pair={{ ...pair, resultUrl: undefined, referenceTrim: { start: 4, end: 9 } }} seekTime={2} />)
    const reference = screen.getByLabelText('Original preview') as HTMLVideoElement
    load(reference, 12)
    expect(reference.currentTime).toBe(6)
    expect(screen.getByRole('button', { name: 'Play preview' })).toBeTruthy()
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
    expect(ready).toHaveBeenCalledExactlyOnceWith('unavailable')
    view.rerender(<PreviewComparison pair={pending} onReady={ready} />)
    expect(screen.queryByLabelText('Original preview')).toBeNull()
    expect(screen.queryByRole('slider', { name: 'Original and preview split' })).toBeNull()
    expect(view.container.querySelector('.preview-comparison-divider')).toBeNull()
    expect(view.container.querySelector('.preview-comparison-labels span')?.textContent).toBe('')
    expect(result.classList.contains('preview-comparison-result')).toBe(false)
    act(() => nextFrame(100))
    fireEvent.change(screen.getByRole('slider', { name: 'Preview position' }), { target: { value: '3' } })
    expect(result.currentTime).toBe(3)
    fireEvent.click(screen.getByRole('button', { name: 'Pause preview' }))
    expect(screen.getByRole('button', { name: 'Play preview' })).toBeTruthy()
  })
})
