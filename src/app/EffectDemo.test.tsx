// @vitest-environment jsdom
import { StrictMode, useRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import EffectDemo from './EffectDemo'
import EffectControl from './EffectControl'
import DetentedSlider from './DetentedSlider'
import { DEFAULT_EFFECT_VALUES } from './effectControls'

let rowTop = 100
let reducedMotion = false
let frame: FrameRequestCallback | undefined
const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden')
const selected = vi.fn()

function Fixture({ disabled = false, bloom = 4, compression = 8, motionBlackBackground }: {
  disabled?: boolean; bloom?: number; compression?: number; motionBlackBackground?: boolean
}) {
  const list = useRef<HTMLDivElement>(null)
  return <>
    <aside style={{ overflowY: 'auto' }}><div ref={list}>
      <button type="button" data-effect-demo="bloom" onClick={selected}>P-frame duplication</button>
      <button type="button" data-effect-demo="stutter" onClick={selected}>Interval repeat</button>
      <button type="button" data-effect-demo="motionExtraction" onClick={selected}>Motion lens</button>
      <EffectControl effect="bloom" value={bloom} onChange={selected} />
      <DetentedSlider label="Codec compression" min={4} max={9} step={1} value={compression} valueText={String(compression)}
        ticks={[4, 5, 6, 7, 8, 9].map(value => ({ value, label: String(value) }))} demo="compression" onChange={selected} />
    </div></aside>
    <button type="button">Elsewhere</button>
    <EffectDemo containerRef={list} effectValues={{ ...DEFAULT_EFFECT_VALUES, bloom }} compression={compression} motionBlackBackground={motionBlackBackground} disabled={disabled} />
  </>
}
const video = () => document.querySelector<HTMLVideoElement>('video[data-effect-demo-video]')
const first = () => screen.getByRole('button', { name: 'P-frame duplication' })
const second = () => screen.getByRole('button', { name: 'Interval repeat' })
function advance(ms = 140) { act(() => vi.advanceTimersByTime(ms)) }
function flushFrame() { act(() => { const next = frame; frame = undefined; next?.(0) }) }
function hover(element: HTMLElement, type = 'mouse', clientX = 0) { fireEvent.pointerOver(element, { pointerType: type, clientX }) }

beforeEach(() => {
  vi.useFakeTimers()
  selected.mockReset()
  rowTop = 100
  reducedMotion = false
  frame = undefined
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  vi.stubGlobal('innerWidth', 1440)
  vi.stubGlobal('innerHeight', 1000)
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query.includes('reduced-motion') ? reducedMotion : true, addEventListener: vi.fn(), removeEventListener: vi.fn() })))
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { frame = callback; return 1 }))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerType: string
    constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerType = init.pointerType ?? 'mouse' }
  })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = this.tagName === 'BUTTON' ? rowTop : this.dataset.effectDemo ? 180 : 0
    const left = this.tagName === 'ASIDE' ? 0 : 8
    const width = this.tagName === 'ASIDE' ? 340 : 324
    const height = this.tagName === 'BUTTON' ? 28 : this.dataset.effectDemo ? 56 : 700
    return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON: () => ({}) }
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (originalHidden) Object.defineProperty(document, 'hidden', originalHidden)
  else Reflect.deleteProperty(document, 'hidden')
})

describe('effect row demonstrations', () => {
  it('loads only the delayed active row and releases its decoder on leave', () => {
    render(<Fixture />)
    expect(video()).toBeNull()
    hover(first())
    advance(139)
    expect(video()).toBeNull()
    advance(1)
    const initial = video()!
    expect(initial.getAttribute('src')).toBe('/examples/effects/detents/bloom-4.mp4')
    expect(initial.muted && initial.loop && initial.playsInline).toBe(true)
    expect(initial.controls).toBe(false)
    expect(selected).not.toHaveBeenCalled()
    hover(second())
    expect(video()).toBeNull()
    expect(initial.getAttribute('src')).toBeNull()
    advance()
    expect(document.querySelectorAll('video[data-effect-demo-video]')).toHaveLength(1)
    expect(video()?.getAttribute('src')).toBe('/examples/effects/detents/stutter-12.mp4')
    fireEvent.pointerOut(second(), { pointerType: 'mouse' })
    expect(video()).toBeNull()
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
  })

  it('plays the VP9 copy where the browser has no H.264 decoder', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(type => type.startsWith('video/webm') ? 'probably' : '')
    render(<Fixture />)
    hover(first())
    advance()
    expect(video()?.getAttribute('src')).toBe('/examples/effects/detents/bloom-4.webm')
  })

  it('updates the row demo with the saved amount and previews slider detents without selecting them', () => {
    const view = render(<Fixture />)
    hover(first())
    advance()
    expect(video()?.getAttribute('src')).toContain('bloom-4')
    view.rerender(<Fixture bloom={5} />)
    expect(video()?.getAttribute('src')).toContain('bloom-5')

    fireEvent.pointerOut(first(), { pointerType: 'mouse' })
    const slider = screen.getByRole('slider', { name: 'Frame repetition' })
    hover(slider, 'mouse', 14)
    advance()
    expect(video()?.getAttribute('src')).toContain('bloom-2')
    fireEvent.pointerMove(slider, { pointerType: 'mouse', clientX: 220 })
    advance()
    expect(video()?.getAttribute('src')).toContain('bloom-4')
    const popup = document.querySelector<HTMLElement>('[data-effect-demo-popup]')!
    const amountControl = slider.closest('[data-effect-demo]')!.getBoundingClientRect()
    expect(Number.parseFloat(popup.style.top) + Number.parseFloat(popup.style.height)).toBeLessThan(amountControl.top)
    expect((slider as HTMLInputElement).value).toBe('5')
    expect(selected).not.toHaveBeenCalled()
  })

  it('supports keyboard focus, lets new pointer intent replace it, and keeps Escape dismissed', () => {
    render(<Fixture />)
    act(() => first().focus())
    advance()
    expect(video()?.getAttribute('src')).toContain('bloom-4')
    hover(second())
    advance()
    expect(video()?.getAttribute('src')).toContain('stutter-12')
    fireEvent.keyDown(screen.getByRole('button', { name: 'Elsewhere' }), { key: 'Escape' })
    advance(1000)
    expect(video()).toBeNull()
    fireEvent.pointerOut(second(), { pointerType: 'mouse' })
    hover(second())
    advance()
    expect(video()).toBeTruthy()
    fireEvent.pointerOut(second(), { pointerType: 'mouse' })
    fireEvent.keyDown(document, { key: 'Tab' })
    act(() => { first().blur(); first().focus() })
    advance()
    expect(video()).toBeTruthy()
    act(() => first().blur())
    expect(video()).toBeNull()
  })

  it('auditions compression detents without changing the saved value and follows it on keyboard focus', () => {
    const view = render(<Fixture />)
    const slider = screen.getByRole('slider', { name: 'Codec compression' }) as HTMLInputElement
    expect(video()).toBeNull()
    hover(slider, 'mouse', 14)
    advance()
    expect(video()?.getAttribute('src')).toBe('/examples/effects/compression/4.mp4')
    fireEvent.pointerMove(slider, { pointerType: 'mouse', clientX: 326 })
    advance()
    expect(video()?.getAttribute('src')).toBe('/examples/effects/compression/9.mp4')
    expect(slider.value).toBe('8')
    expect(selected).not.toHaveBeenCalled()

    fireEvent.pointerOut(slider, { pointerType: 'mouse' })
    act(() => slider.focus())
    advance()
    expect(video()?.getAttribute('src')).toBe('/examples/effects/compression/8.mp4')
    view.rerender(<Fixture compression={7} />)
    expect(video()?.getAttribute('src')).toBe('/examples/effects/compression/7.mp4')
  })

  it('uses the current Motion lens background in the hover clip', () => {
    const view = render(<Fixture />)
    hover(screen.getByRole('button', { name: 'Motion lens' }))
    advance()
    expect(video()?.getAttribute('src')).toBe('/examples/effects/detents/motionExtraction-2.mp4')
    view.rerender(<Fixture motionBlackBackground />)
    expect(video()?.getAttribute('src')).toBe('/examples/effects/detents/motionExtraction-black-2.mp4')
  })

  it('does not bypass its delay on scroll, stops when clipped, and does not poll each frame', () => {
    render(<Fixture />)
    hover(first())
    advance(50)
    fireEvent.scroll(document.querySelector('aside')!)
    flushFrame()
    expect(video()).toBeNull()
    advance(90)
    expect(video()).toBeTruthy()
    const scheduled = vi.mocked(requestAnimationFrame).mock.calls.length
    advance(1000)
    expect(vi.mocked(requestAnimationFrame).mock.calls.length).toBe(scheduled)
    rowTop = 690
    fireEvent.scroll(document.querySelector('aside')!)
    flushFrame()
    expect(video()).toBeNull()
    advance(1000)
    expect(video()).toBeNull()
  })

  it('loads the actual first frame without playback for reduced motion and survives StrictMode setup replay', () => {
    reducedMotion = true
    render(<StrictMode><Fixture /></StrictMode>)
    hover(first())
    advance()
    const element = video()!
    expect(element.getAttribute('src')).toBe('/examples/effects/detents/bloom-4.mp4')
    fireEvent.loadedData(element)
    expect(element.style.visibility).toBe('visible')
    expect(element.currentTime).toBe(0)
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
  })

  it('stops and releases on page hiding, disabling or decode failure', () => {
    const view = render(<Fixture />)
    hover(first())
    advance()
    const initial = video()!
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    fireEvent(document, new Event('visibilitychange'))
    expect(video()).toBeNull()
    expect(initial.getAttribute('src')).toBeNull()
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    hover(second())
    advance()
    fireEvent.error(video()!)
    expect(video()).toBeNull()
    fireEvent.pointerOut(second(), { pointerType: 'mouse' })
    hover(second())
    advance()
    view.rerender(<Fixture disabled />)
    expect(video()).toBeNull()
    advance(1000)
    expect(video()).toBeNull()
  })

  it('keeps touch selection intact and contains the small keyboard preview inside the sidebar', () => {
    vi.stubGlobal('innerWidth', 375)
    vi.stubGlobal('innerHeight', 700)
    render(<Fixture />)
    hover(first(), 'touch')
    advance()
    expect(video()).toBeNull()
    fireEvent.click(first())
    expect(selected).toHaveBeenCalledOnce()
    fireEvent.keyDown(document, { key: 'Tab' })
    act(() => second().focus())
    advance()
    const popup = document.querySelector<HTMLElement>('[data-effect-demo-popup]')!
    const sidebar = document.querySelector('aside')!.getBoundingClientRect()
    expect(Number.parseFloat(popup.style.left)).toBeGreaterThanOrEqual(8)
    expect(Number.parseFloat(popup.style.width)).toBe(144)
    expect(Number.parseFloat(popup.style.height)).toBe(81)
    expect(Number.parseFloat(popup.style.left) + Number.parseFloat(popup.style.width)).toBeLessThanOrEqual(sidebar.right - 8)
    expect(Number.parseFloat(popup.style.top) + Number.parseFloat(popup.style.height)).toBeLessThanOrEqual(692)
  })
})
