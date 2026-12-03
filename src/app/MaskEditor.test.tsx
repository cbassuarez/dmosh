// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MaskEditor from './MaskEditor'

const mocks = vi.hoisted(() => ({ support: vi.fn(), extract: vi.fn(), track: vi.fn() }))
vi.mock('../mosh/subjectTracking', () => ({ subjectTrackingUnavailable: mocks.support, trackSubject: mocks.track }))
vi.mock('../mosh/sourceFrames', () => ({ extractSourceFrames: mocks.extract }))
const file = new File(['video'], 'flowers.mov', { type: 'video/quicktime' })

beforeEach(() => {
  mocks.support.mockReset().mockResolvedValue(undefined)
  mocks.extract.mockReset().mockResolvedValue({ width: 2, height: 2, frames: [new Uint8Array(12)], timestamps: [0], endTime: 1 })
  mocks.track.mockReset()
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function (this: HTMLDialogElement) { this.open = true } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function (this: HTMLDialogElement) { this.open = false } })
  vi.stubGlobal('URL', class extends URL { static createObjectURL = vi.fn(() => 'blob:source'); static revokeObjectURL = vi.fn() })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
afterEach(async () => { await act(async () => { await Promise.resolve() }); cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('effect area editor', () => {
  it('keeps edits private until Apply and supports a keyboard-created rectangle', async () => {
    const onChange = vi.fn(), onClose = vi.fn()
    render(<MaskEditor file={file} onChange={onChange} onClose={onClose} />)
    await act(async () => { await Promise.resolve() })
    fireEvent.click(screen.getByRole('button', { name: 'Add point' }))
    fireEvent.change(screen.getByRole('spinbutton', { name: 'X' }), { target: { value: '10' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add point' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Affect outside the selection' }))
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Apply area' }))
    expect(onChange).toHaveBeenCalledWith({ kind: 'rectangle', points: [{ x: 0.1, y: 0.25 }, { x: 0.75, y: 0.75 }], invert: true })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('does not publish a partial polygon or a cancelled edit', async () => {
    const onChange = vi.fn(), onClose = vi.fn()
    render(<MaskEditor file={file} onChange={onChange} onClose={onClose} />)
    await act(async () => { await Promise.resolve() })
    fireEvent.click(screen.getByRole('button', { name: 'Polygon' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add point' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add point' }))
    expect((screen.getByRole('button', { name: 'Apply area' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Close effect area' }))
    expect(onChange).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('waits for normalized source frames and reuses them when switching tools', async () => {
    let finish!: (value: unknown) => void
    mocks.extract.mockReturnValue(new Promise(resolve => { finish = resolve }))
    render(<MaskEditor file={file} value={{ kind: 'rectangle', points: [{ x: 0.2, y: 0.2 }, { x: 0.8, y: 0.8 }] }} onChange={vi.fn()} onClose={vi.fn()} />)
    expect((screen.getByRole('button', { name: 'Apply area' }) as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { finish({ width: 2, height: 2, frames: [new Uint8Array(12)], timestamps: [0], endTime: 1 }); await Promise.resolve() })
    expect((screen.getByRole('button', { name: 'Apply area' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Polygon' }))
    expect(mocks.extract).toHaveBeenCalledOnce()
  })

  it('removes the effect area explicitly', async () => {
    const onChange = vi.fn()
    render(<MaskEditor file={file} value={{ kind: 'ellipse', points: [{ x: 0.2, y: 0.2 }, { x: 0.8, y: 0.8 }] }} onChange={onChange} onClose={vi.fn()} />)
    await act(async () => { await Promise.resolve() })
    fireEvent.click(screen.getByRole('button', { name: 'Remove area' }))
    expect(onChange).toHaveBeenCalledWith(undefined)
  })

  it('maps pointer positions to the displayed source box and stops dragging on cancel', async () => {
    vi.stubGlobal('PointerEvent', class extends MouseEvent {
      readonly pointerId: number; readonly isPrimary: boolean; readonly pointerType: string
      constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; this.isPrimary = init.isPrimary ?? true; this.pointerType = init.pointerType ?? 'mouse' }
    })
    const onChange = vi.fn()
    render(<MaskEditor file={file} onChange={onChange} onClose={vi.fn()} />)
    await act(async () => { await Promise.resolve() })
    const svg = screen.getByRole('img', { name: 'Effect area on source image' })
    Object.defineProperty(svg, 'setPointerCapture', { configurable: true, value: vi.fn() })
    vi.spyOn(svg.parentElement!, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 50, width: 400, height: 200 } as DOMRect)
    fireEvent.pointerDown(svg, { clientX: 200, clientY: 100, pointerId: 7, isPrimary: true, pointerType: 'mouse', button: 0 })
    fireEvent.pointerMove(svg, { clientX: 400, clientY: 200, pointerId: 7 })
    fireEvent.pointerCancel(svg, { pointerId: 7 })
    fireEvent.pointerMove(svg, { clientX: 900, clientY: 900, pointerId: 7 })
    fireEvent.click(screen.getByRole('button', { name: 'Apply area' }))
    expect(onChange).toHaveBeenCalledWith({ kind: 'rectangle', points: [{ x: 0.25, y: 0.25 }, { x: 0.75, y: 0.75 }], invert: false })
  })

  it('explains unsupported tracking while leaving geometry tools available', async () => {
    mocks.support.mockResolvedValue('Subject tracking needs WebGPU. You can still draw an area.')
    render(<MaskEditor file={file} onChange={vi.fn()} onClose={vi.fn()} />)
    await waitFor(() => expect((screen.getByRole('button', { name: 'Track subject' }) as HTMLButtonElement).disabled).toBe(true))
    expect((screen.getByRole('button', { name: 'Polygon' }) as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByText('Subject tracking needs WebGPU. You can still draw an area.')).toBeTruthy()
    expect(mocks.extract).toHaveBeenCalledOnce()
    expect(mocks.track).not.toHaveBeenCalled()
  })

  it('lists uncertain frame indexes and confirms a frame stays clean even after inversion', async () => {
    const pixels = btoa(String.fromCharCode(255, 255, 255, 255))
    mocks.track.mockResolvedValue({ kind: 'subject', width: 2, height: 2, frames: [pixels], uncertainFrames: [0] })
    const onChange = vi.fn()
    render(<MaskEditor file={file} onChange={onChange} onClose={vi.fn()} />)
    await act(async () => { await Promise.resolve() })
    fireEvent.click(screen.getByRole('button', { name: 'Track subject' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add point' }))
    fireEvent.click(screen.getByRole('button', { name: 'Track selected subject' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('uncertain on frames 0'))
    expect(screen.getByRole('combobox', { name: 'Jump to uncertain frame' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Leave this frame clean' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Affect outside the selection' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply area' }))
    expect(onChange).toHaveBeenCalledWith({ kind: 'subject', width: 2, height: 2, frames: [pixels], uncertainFrames: [], clearedFrames: [0], invert: true })
  })

  it('does not apply an existing area when normalized source preparation fails', async () => {
    mocks.extract.mockRejectedValue(new Error('The source could not be decoded.'))
    render(<MaskEditor file={file} value={{ kind: 'rectangle', points: [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.9 }] }} onChange={vi.fn()} onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('The source could not be decoded.'))
    expect((screen.getByRole('button', { name: 'Apply area' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
