// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MoshApp from './MoshApp'

const mocks = vi.hoisted(() => ({
  process: vi.fn(), inspect: vi.fn(), preview: vi.fn(), invoke: vi.fn(),
  check: vi.fn(), save: vi.fn(), install: vi.fn(), menu: vi.fn(), unlisten: vi.fn(),
}))
vi.mock('../mosh/processQueue', () => ({ processMoshQueued: mocks.process }))
vi.mock('./EffectPreview', () => ({ default: (props: { trim?: { start: number; end: number }; enabled?: boolean }) => {
  mocks.preview(props)
  return <div data-testid="effect-preview" data-trim={JSON.stringify(props.trim)} data-enabled={String(props.enabled)} />
} }))
vi.mock('./mediaInfo', async () => ({ ...await vi.importActual<typeof import('./mediaInfo')>('./mediaInfo'), inspectMedia: mocks.inspect }))
vi.mock('./useLatestRelease', () => ({ useLatestRelease: () => '0.2.2' }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async (_event: string, callback: (event: { payload: string }) => void) => { mocks.menu.mockImplementation(callback); return mocks.unlisten } }))
vi.mock('@tauri-apps/plugin-updater', () => ({ check: mocks.check }))
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn(async () => {}) }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: mocks.save }))

const sourceInfo = { width: 3840, height: 2160, duration: 10.416667, fps: 24, hasAudio: true }
const outputInfo = { width: 960, height: 540, duration: 16.666667, fps: 24, hasAudio: true }

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.setItem('dmosh:started:v1', '1')
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__')
  vi.stubGlobal('fetch', vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(4) })))
  let blobId = 0
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => `blob:workflow-${++blobId}`)
    static revokeObjectURL = vi.fn()
  })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  mocks.process.mockResolvedValue(new Blob(['rendered video']))
  mocks.inspect.mockImplementation(async (blob: Blob) => blob instanceof File ? sourceInfo : outputInfo)
  mocks.invoke.mockImplementation(async (command: string) => command === 'updater_enabled' ? true : command === 'license_status' ? { mode: 'licensed', remaining: 0 } : undefined)
  mocks.check.mockResolvedValue({ version: '0.2.3', download: vi.fn(async () => {}), install: mocks.install, close: vi.fn(async () => {}) })
  mocks.install.mockResolvedValue(undefined)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__')
  localStorage.clear()
})

async function importPhone() {
  const input = document.querySelector('input[type=file]')!
  fireEvent.change(input, { target: { files: [new File(['original phone video'], 'IMG_0456.MOV', { type: 'video/quicktime' })] } })
  await screen.findByRole('spinbutton', { name: 'Section in' })
}
async function moshBrowser() {
  fireEvent.click(screen.getByRole('button', { name: 'Mosh' }))
  await waitFor(() => expect(screen.getByRole('link', { name: 'download' })).toBeTruthy())
}
function download() { return screen.getByRole('link', { name: 'download' }) as HTMLAnchorElement }

// These tests exercise the real app state and callbacks. They do not claim
// codec acceptance: rendering and metadata parsing are controlled fixtures.
describe('phone footage workflow state', () => {
  it('keeps audio by default and navigates internal pages in the current tab', async () => {
    render(<MoshApp />)
    expect(screen.getByRole('button', { name: 'Keep audio' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('link', { name: 'about' }).getAttribute('target')).toBeNull()
    expect(screen.getByRole('link', { name: 'desktop build' }).getAttribute('target')).toBeNull()
    await importPhone()
    await moshBrowser()
    expect(mocks.process.mock.calls[0][1].keepAudio).toBe(true)
  })

  it('imports supported video files with missing MIME and reuses the connected picker', async () => {
    render(<MoshApp />)
    const picker = screen.getByLabelText('Browse video') as HTMLInputElement
    expect(picker.closest('button')).toBeNull()
    fireEvent.change(picker, { target: { files: [new File(['phone video'], 'IMG_0456.MOV', { type: '' })] } })
    await screen.findByRole('spinbutton', { name: 'Section in' })
    expect(screen.getByText('IMG_0456.MOV')).toBeTruthy()
    expect(picker.isConnected).toBe(true)
    const click = vi.spyOn(picker, 'click')
    fireEvent.keyDown(window, { key: 'o', metaKey: true })
    expect(click).toHaveBeenCalledOnce()
    fireEvent.change(picker, { target: { files: [new File(['second video'], 'replacement.mp4', { type: 'application/octet-stream' })] } })
    await screen.findByText('replacement.mp4')
    expect(screen.queryByText('IMG_0456.MOV')).toBeNull()
  })

  it('preserves the last good file and its filename after edits and a failed render', async () => {
    render(<MoshApp />)
    await importPhone()
    await moshBrowser()
    const firstUrl = download().getAttribute('href')
    const firstFilename = download().getAttribute('download')
    expect(firstFilename).toBe('dmosh-bloom-take-1.mp4')

    fireEvent.click(screen.getByRole('button', { name: 'P-frame shuffle' }))
    expect(download().getAttribute('href')).toBe(firstUrl)
    expect(download().getAttribute('download')).toBe(firstFilename)
    expect(screen.getByLabelText('Export details').textContent).toContain('P-frame duplication')

    let fail!: (error: Error) => void
    mocks.process.mockReturnValueOnce(new Promise<Blob>((_resolve, reject) => { fail = reject }))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    fireEvent.click(screen.getByRole('button', { name: 'Mosh' }))
    expect(screen.getByRole('button', { name: 'moshing…' })).toBeTruthy()
    expect(download().getAttribute('href')).toBe(firstUrl)
    expect(mocks.preview.mock.lastCall?.[0].enabled).toBe(false)
    await act(async () => { fail(new Error('Unsupported video')) })
    expect(screen.getByText('Unsupported video')).toBeTruthy()
    expect(download().getAttribute('href')).toBe(firstUrl)
    expect(download().getAttribute('download')).toBe(firstFilename)
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(firstUrl)
    expect(logged).toHaveBeenCalled()
  })

  it('keeps a preferred take, compares both actual URLs, and downloads the selected take', async () => {
    render(<MoshApp />)
    await importPhone()
    await moshBrowser()
    const firstUrl = download().getAttribute('href')
    const firstFilename = download().getAttribute('download')
    fireEvent.click(screen.getByRole('button', { name: 'keep current' }))
    expect(screen.getByRole('button', { name: 'kept' }).hasAttribute('disabled')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'P-frame shuffle' }))
    fireEvent.change(screen.getByRole('slider', { name: 'Shuffle group size' }), { target: { value: '6' } })
    fireEvent.click(screen.getByRole('button', { name: 'Mosh' }))
    await screen.findByRole('button', { name: 'current · 2' })
    const secondUrl = download().getAttribute('href')
    expect(secondUrl).not.toBe(firstUrl)
    expect(download().getAttribute('download')).toBe('dmosh-shuffle-take-2.mp4')
    expect(mocks.process.mock.calls[0][1]).toMatchObject({ effect: 'bloom', intensity: 2 / 3, compression: 8 })
    expect(mocks.process.mock.calls[1][1]).toMatchObject({ effect: 'shuffle', intensity: 2 / 7, compression: 8 })
    expect(Object.isFrozen(mocks.process.mock.calls[0][1])).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'compare' }))
    expect(screen.getByLabelText('Kept take comparison').getAttribute('src')).toBe(firstUrl)
    expect(screen.getByLabelText('Current take comparison').getAttribute('src')).toBe(secondUrl)
    fireEvent.click(screen.getByRole('button', { name: 'kept · 1' }))
    expect(download().getAttribute('href')).toBe(firstUrl)
    expect(download().getAttribute('download')).toBe(firstFilename)
    fireEvent.click(screen.getByRole('button', { name: 'current · 2' }))
    expect(download().getAttribute('href')).toBe(secondUrl)
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(firstUrl)
  })

  it('passes source seconds to both preview and export, separately from effect range', async () => {
    render(<MoshApp />)
    await importPhone()
    expect(mocks.preview.mock.lastCall?.[0].trim).toBeUndefined()
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Section in' }), { target: { value: '4' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Section out' }), { target: { value: '6' } })
    fireEvent.change(screen.getByRole('slider', { name: 'Mosh start' }), { target: { value: '40' } })
    fireEvent.change(screen.getByRole('slider', { name: 'Mosh end' }), { target: { value: '60' } })
    fireEvent.click(screen.getByRole('button', { name: 'preview' }))
    expect(mocks.preview.mock.lastCall?.[0].trim).toEqual({ start: 4, end: 6 })
    expect(mocks.preview.mock.lastCall?.[0].range).toEqual({ start: 0.4, end: 0.6 })
    await moshBrowser()
    expect(mocks.process.mock.calls[0][1]).toMatchObject({ trim: { start: 4, end: 6 }, range: { start: 0.4, end: 0.6 } })
    expect(Object.isFrozen(mocks.process.mock.calls[0][1].trim)).toBe(true)
  })

  it('remembers actual units per effect and keeps codec compression independent', async () => {
    render(<MoshApp />)
    expect(screen.queryByRole('slider', { name: 'Amount' })).toBeNull()
    const repetition = screen.getByRole('slider', { name: 'Frame repetition' }) as HTMLInputElement
    expect([repetition.min, repetition.max, repetition.step, repetition.value]).toEqual(['2', '5', '1', '4'])
    fireEvent.change(repetition, { target: { value: '3' } })
    const compressionSection = screen.getByText('Codec compression', { selector: 'summary' })
    fireEvent.click(compressionSection)
    const compressionSlider = document.querySelector('input[aria-label="Codec compression"]')!
    fireEvent.change(compressionSlider, { target: { value: '6' } })
    fireEvent.click(screen.getByRole('button', { name: 'P-frame shuffle' }))
    expect((screen.getByRole('slider', { name: 'Shuffle group size' }) as HTMLInputElement).value).toBe('3')
    fireEvent.change(screen.getByRole('slider', { name: 'Shuffle group size' }), { target: { value: '6' } })
    fireEvent.click(screen.getByRole('button', { name: 'P-frame duplication' }))
    expect((screen.getByRole('slider', { name: 'Frame repetition' }) as HTMLInputElement).value).toBe('3')
    fireEvent.click(screen.getByRole('button', { name: 'P-frame shuffle' }))
    expect((screen.getByRole('slider', { name: 'Shuffle group size' }) as HTMLInputElement).value).toBe('6')
    await importPhone()
    await moshBrowser()
    expect(mocks.process.mock.calls[0][1]).toMatchObject({ effect: 'shuffle', intensity: 2 / 7, compression: 6 })
    fireEvent.click(screen.getByRole('button', { name: 'Residual sort' }))
    await moshBrowser()
    expect(mocks.process.mock.calls[1][1]).toMatchObject({ effect: 'sort', compression: 6 })
  })

  it('protects unsaved kept and current desktop takes independently', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true })
    mocks.save.mockResolvedValue('/tmp/chosen-result.mp4')
    render(<MoshApp />)
    await screen.findByRole('button', { name: 'Install and restart' })
    await importPhone()
    fireEvent.click(screen.getByRole('button', { name: 'Mosh' }))
    await screen.findByRole('button', { name: 'current · 1' })
    fireEvent.click(screen.getByRole('button', { name: 'keep current' }))
    fireEvent.click(screen.getByRole('button', { name: 'P-frame shuffle' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mosh' }))
    await screen.findByRole('button', { name: 'current · 2' })

    const install = () => screen.getByRole('button', { name: 'Install and restart' }) as HTMLButtonElement
    expect(install().disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'save…' }))
    await screen.findByRole('button', { name: 'saved · save again…' })
    expect(mocks.save.mock.calls[0][0].defaultPath).toBe('dmosh-shuffle-take-2.mp4')
    expect(install().disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'kept · 1' }))
    fireEvent.click(screen.getByRole('button', { name: 'save…' }))
    await waitFor(() => expect(install().disabled).toBe(false))
    expect(mocks.save.mock.calls[1][0].defaultPath).toBe('dmosh-bloom-take-1.mp4')
    expect(mocks.invoke.mock.calls.filter(([command]) => command === 'write_file')).toHaveLength(2)
  })
})
