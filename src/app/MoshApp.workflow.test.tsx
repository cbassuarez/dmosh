// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MoshApp from './MoshApp'
import type { EffectMask, FrameInterval } from '../mosh/selection'
import type { PreviewLifecycle } from './EffectPreview'
import type { PreparationUpdate } from './openingPreview'

const mocks = vi.hoisted(() => ({
  process: vi.fn(), inspect: vi.fn(), preview: vi.fn(), invoke: vi.fn(),
  check: vi.fn(), save: vi.fn(), install: vi.fn(), menu: vi.fn(), unlisten: vi.fn(), timeline: vi.fn(),
}))
vi.mock('../mosh/processQueue', () => ({ processMoshQueued: mocks.process }))
vi.mock('../mosh/sourceFrames', () => ({ inspectSourceTimeline: mocks.timeline }))
vi.mock('./MaskEditor', () => ({ default: ({ onChange, onClose }: { onChange: (value: EffectMask) => void; onClose: () => void }) => (
  <div role="dialog" aria-label="Fixture mask editor">
    <button type="button" onClick={() => { onChange({ kind: 'rectangle', points: [{ x: 0.2, y: 0.3 }, { x: 0.7, y: 0.8 }] }); onClose() }}>Apply fixture area</button>
  </div>
) }))
vi.mock('./EffectPreview', () => ({ default: (props: { trimToFrameRange?: boolean; sectionStart?: number; enabled?: boolean; active?: boolean; frameRange?: FrameInterval; mask?: EffectMask; seekTime?: number; motionBlackBackground?: boolean; comparisonEnabled?: boolean; onLifecycleChange?: (state: PreviewLifecycle) => void }) => {
  mocks.preview(props)
  return <div data-testid="effect-preview" data-enabled={String(props.enabled)} data-active={String(props.active)} />
} }))
vi.mock('./mediaInfo', async () => ({ ...await vi.importActual<typeof import('./mediaInfo')>('./mediaInfo'), inspectMedia: mocks.inspect }))
vi.mock('./useLatestRelease', () => ({ useLatestRelease: () => '0.2.2' }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async (_event: string, callback: (event: { payload: string }) => void) => { mocks.menu.mockImplementation(callback); return mocks.unlisten } }))
vi.mock('@tauri-apps/plugin-updater', () => ({ check: mocks.check }))
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn(async () => {}) }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: mocks.save }))

const sourceInfo = { width: 3840, height: 2160, duration: 10.416667, fps: 24, hasAudio: true }
const downloads: { url: string; filename: string }[] = []
const outputInfo = { width: 960, height: 540, duration: 16.666667, fps: 24, hasAudio: true }

beforeEach(() => {
  vi.resetAllMocks()
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function (this: HTMLDialogElement) { this.open = true } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function (this: HTMLDialogElement) { this.open = false } })
  downloads.length = 0
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    if (this.download) downloads.push({ url: this.href, filename: this.download })
  })
  mocks.save.mockResolvedValue('/tmp/export.mp4')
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
  mocks.timeline.mockResolvedValue({
    timestamps: Array.from({ length: 250 }, (_, index) => index / 24 + (index % 2 ? 0.01 : 0)),
    endTime: 250 / 24, width: 960, height: 540,
  })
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
const installButton = () => screen.getByRole('button', { name: 'Install and restart' }) as HTMLButtonElement

async function approveReplacement() {
  expect(screen.getByRole('alertdialog')).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Replace clip' })) })
}

function dropFile(file: File) {
  return fireEvent.drop(window, { dataTransfer: { types: ['Files'], files: [file] } })
}

async function downloadBrowser() {
  const next = downloads.length + 1
  fireEvent.click(screen.getByRole('button', { name: 'Download' }))
  await waitFor(() => expect(downloads).toHaveLength(next))
  return downloads[next - 1]
}

// These tests exercise the real app state and callbacks. They do not claim
// codec acceptance: rendering and metadata parsing are controlled fixtures.
describe('two-clip transition example', () => {
  function video() {
    return new Response(new Uint8Array([0, 0, 0, 12, 102, 116, 121, 112, 105, 115, 111, 109]))
  }

  beforeEach(() => {
    window.history.replaceState({}, '', '/?example=transition&clipB=https://example.org/untrusted.mp4')
    localStorage.removeItem('dmosh:started:v1')
    vi.stubGlobal('fetch', vi.fn(async () => video()))
  })
  afterEach(() => { window.history.replaceState({}, '', '/') })

  it('opens the two built-in clips directly and previews and exports the guide settings', async () => {
    render(<MoshApp />)
    await screen.findByTestId('effect-preview')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(localStorage.getItem('dmosh:started:v1')).toBeNull()
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      '/datamosh-transition/clip-a.mp4', '/datamosh-transition/clip-b.mp4',
    ])
    expect(fetch).toHaveBeenCalledWith('/datamosh-transition/clip-a.mp4', expect.objectContaining({ mode: 'same-origin', redirect: 'error' }))
    const recipe = { effect: 'transition', intensity: 0.7, dropI: true, dropP: false, compression: 6, trimToFrameRange: false }
    const preview = mocks.preview.mock.lastCall?.[0]
    expect(preview).toMatchObject({ ...recipe, active: true, enabled: true, clipA: { name: 'clip-a.mp4' }, clipB: { name: 'clip-b.mp4' } })
    expect(preview.frameRange).toBeUndefined()
    expect(mocks.process).not.toHaveBeenCalled()
    await downloadBrowser()
    expect(mocks.process.mock.calls[0][0]).toEqual([preview.clipA, preview.clipB])
    expect(mocks.process.mock.calls[0][1]).toMatchObject({ ...recipe, keepAudio: false, comparison: false })
  })

  it('lands on Tune on a phone and lets the visitor change clip B', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: q.includes('max-width: 767px'), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }))
    render(<MoshApp />)
    const removal = await screen.findByRole('slider', { name: 'Removal window' })
    expect((removal as HTMLInputElement).value).toBe('70')
    fireEvent.change(removal, { target: { value: '25' } })
    fireEvent.click(screen.getByRole('button', { name: 'Clip' }))
    const replacement = new File(['new video'], 'new-b.mov', { type: 'video/quicktime' })
    fireEvent.change(screen.getByLabelText('Browse clip B'), { target: { files: [replacement] } })
    await approveReplacement()
    expect(mocks.preview.mock.lastCall?.[0]).toMatchObject({ clipB: replacement, intensity: 0.25 })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it.each([404, 200])('offers a retry without installing half a pair when clip B is missing (HTTP %s)', async status => {
    vi.mocked(fetch).mockResolvedValueOnce(video()).mockResolvedValueOnce(new Response('<html>missing</html>', { status }))
    render(<MoshApp />)
    const retry = await screen.findByRole('button', { name: 'Retry example' })
    expect(mocks.preview).not.toHaveBeenCalled()
    fireEvent.click(retry)
    await screen.findByTestId('effect-preview')
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each(['A', 'B'])('a personal clip %s wins even when the sample response arrives later', async slot => {
    let resolve!: (response: Response) => void
    vi.mocked(fetch).mockReturnValueOnce(new Promise(done => { resolve = done }))
    render(<MoshApp />)
    const input = screen.getByLabelText(`Browse clip ${slot}`)
    fireEvent.change(input, { target: { files: [new File(['mine'], 'own.mp4', { type: 'video/mp4' })] } })
    expect(vi.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true)
    await act(async () => resolve(video()))
    expect(screen.getByText('own.mp4')).toBeTruthy()
    expect(screen.queryByText(/clip-[ab]\.mp4/)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each(['desktop', 'unknown'])('leaves startup alone for %s', async mode => {
    if (mode === 'desktop') Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true })
    else window.history.replaceState({}, '', '/?example=other')
    localStorage.setItem('dmosh:started:v1', '1')
    await act(async () => { render(<MoshApp />) })
    expect(fetch).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Browse video')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Keep audio' }).getAttribute('aria-pressed')).toBe('true')
    expect(!!screen.queryByRole('link', { name: 'Datamosh transition' })).toBe(mode !== 'desktop')
  })
})

describe('early Section editing', () => {
  const clock = { timestamps: [0, 0.2, 1.1, 3.7, 7.4, 11.3], endTime: 13, width: 360, height: 200 }
  const source = { file: new File(['proxy'], 'proxy.mp4'), hasAudio: false, color: null }
  async function begin() {
    const worker = {
      postMessage: vi.fn(), terminate: vi.fn(),
      onmessage: null as null | ((event: { data: PreparationUpdate }) => void),
    }
    vi.stubGlobal('Worker', class { constructor() { return worker } })
    mocks.inspect.mockResolvedValueOnce({ ...sourceInfo, duration: 13, fps: 60 })
    render(<MoshApp />)
    const file = new File(['input'], 'long.mp4', { type: 'video/mp4' })
    Object.defineProperty(file, 'size', { value: 5 * 1024 * 1024 })
    dropFile(file)
    await waitFor(() => expect(worker.postMessage).toHaveBeenCalledOnce())
    const emit = async (data: PreparationUpdate) => { await act(async () => { worker.onmessage?.({ data }) }) }
    await emit({ sourceTimeline: clock })
    return { worker, emit }
  }

  it('accepts edits before the opening and uses them exactly once the verified timeline arrives', async () => {
    const { worker, emit } = await begin()
    const download = screen.getByRole('button', { name: 'Download' }) as HTMLButtonElement
    const mask = screen.getByRole('button', { name: 'Mask effect' })
    fireEvent.change(screen.getByLabelText('Section in'), { target: { value: '2' } })
    await emit({ opening: source })
    await emit({ phase: 'Preparing clip', progress: 0.38 })
    fireEvent.click(screen.getByLabelText('Invert section'))
    fireEvent.change(screen.getByLabelText('Section out'), { target: { value: '5' } })
    fireEvent.click(screen.getByLabelText('Trim export to selection'))
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('38')
    expect(download.disabled).toBe(true)
    expect(mask.getAttribute('aria-disabled')).toBe('true')
    expect(mocks.preview.mock.lastCall?.[0]).toMatchObject({
      enabled: false, preparingSource: true, seekTime: 7.4, frameRange: undefined, opening: undefined,
    })
    expect(worker.terminate).not.toHaveBeenCalled()
    expect(worker.postMessage).toHaveBeenCalledOnce()
    await emit({ timeline: clock, source })
    expect(mocks.timeline).not.toHaveBeenCalled()
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(download.disabled).toBe(false)
    expect(mask.getAttribute('aria-disabled')).toBe('false')
    const recipe = { frameRange: { in: 2, out: 5, invert: true }, trimToFrameRange: true }
    expect(mocks.preview.mock.lastCall?.[0]).toMatchObject({ ...recipe, enabled: true, sectionStart: 1.1 })
    await downloadBrowser()
    expect(mocks.process.mock.lastCall?.[1]).toMatchObject(recipe)
  })

  it('offers Section on a phone and clamps the out point to a shorter fallback clock', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width: 767px'), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }))
    const { worker, emit } = await begin()
    fireEvent.click(screen.getByRole('button', { name: 'Section' }))
    fireEvent.change(screen.getByLabelText('Section in'), { target: { value: '1' } })
    fireEvent.change(screen.getByLabelText('Section out'), { target: { value: '5' } })
    await emit({ fallback: true })
    expect(worker.postMessage).toHaveBeenLastCalledWith('resume')
    await emit({ timeline: { ...clock, timestamps: [0, 1, 2, 4], startTime: 0.25 }, source })
    expect(mocks.preview.mock.lastCall?.[0]).toMatchObject({ frameRange: { in: 1, out: 4 }, seekTime: 4.25 })
    expect((screen.getByLabelText('Section out') as HTMLInputElement).value).toBe('4')
  })

  it('discards an interval entirely beyond the final timeline and never trims to stale bounds', async () => {
    const { emit } = await begin()
    fireEvent.change(screen.getByLabelText('Section in'), { target: { value: '4' } })
    fireEvent.click(screen.getByLabelText('Trim export to selection'))
    await emit({ timeline: { ...clock, timestamps: [0, 1, 2] }, source })
    expect(mocks.preview.mock.lastCall?.[0]).toMatchObject({
      frameRange: { in: 0, out: 3 }, seekTime: undefined, trimToFrameRange: false,
    })
    fireEvent.change(screen.getByLabelText('Section in'), { target: { value: '1' } })
    expect(mocks.preview.mock.lastCall?.[0].trimToFrameRange).toBe(false)
  })

  it('keeps a failed selection gated until retry verifies the source and retains an edit through the end', async () => {
    const { worker, emit } = await begin()
    fireEvent.change(screen.getByLabelText('Section in'), { target: { value: '3' } })
    fireEvent.click(screen.getByLabelText('Trim export to selection'))
    await emit({ error: 'No decoded timestamps', name: 'Error' })
    const download = screen.getByRole('button', { name: 'Download' }) as HTMLButtonElement
    expect(download.disabled).toBe(true)
    expect(mocks.preview.mock.lastCall?.[0].enabled).toBe(false)
    expect(screen.getByRole('button', { name: 'Mask effect' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(worker.postMessage).toHaveBeenCalledTimes(2)
    await emit({ timeline: { ...clock, timestamps: [...clock.timestamps, 12.7] }, source })
    expect(download.disabled).toBe(false)
    await downloadBrowser()
    expect(mocks.process.mock.lastCall?.[1]).toMatchObject({ frameRange: { in: 3, out: 7 }, trimToFrameRange: true })
  })
})

describe('phone footage workflow state', () => {
  it.each(['web', 'desktop'])('shows processing progress and the appropriate desktop callout on %s', async (platform) => {
    if (platform === 'desktop') Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true })
    const desktopLink = () => screen.queryByRole('link', { name: /Try dmosh desktop/ })
    const timeline = { timestamps: [0, 0.04, 0.08], endTime: 0.12, width: 960, height: 540 }
    let finishReading!: (value: typeof timeline) => void
    mocks.timeline.mockImplementationOnce((_file, _signal, onPhase) => {
      onPhase('Converting HDR to SDR')
      return new Promise(resolve => { finishReading = resolve })
    })
    render(<MoshApp />)
    expect(screen.getByText('load a clip to begin')).toBeTruthy()
    expect(desktopLink()).toBeNull()
    const picker = screen.getByLabelText('Browse video')
    fireEvent.change(picker, { target: { files: [new File(['phone video'], 'IMG_0456.MOV', { type: 'video/quicktime' })] } })
    const preparing = screen.getByRole('button', { name: platform === 'desktop' ? 'Export' : 'Download' }) as HTMLButtonElement
    const activity = screen.getByRole('status', { name: 'Editor activity' })
    expect(preparing.disabled).toBe(true)
    expect(preparing.getAttribute('aria-busy')).toBeNull()
    expect(preparing.querySelector('.gel-symbol')).toBeTruthy()
    expect(preparing.querySelector('svg')).toBeNull()
    expect(screen.queryByText(/Reading source frame timestamps/)).toBeNull()
    expect(activity.textContent).toBe('Converting HDR to SDR')
    expect(Boolean(desktopLink())).toBe(platform === 'web')
    expect(screen.queryByText('load a clip to begin')).toBeNull()
    await act(async () => { finishReading(timeline) })
    const exportButton = screen.getByRole('button', { name: platform === 'desktop' ? 'Export' : 'Download' }) as HTMLButtonElement
    expect(exportButton.disabled).toBe(false)
    expect(activity.textContent).toBe(platform === 'desktop' ? 'Ready to export' : 'Ready to download')
    expect(desktopLink()).toBeNull()

    act(() => { mocks.preview.mock.lastCall?.[0].onLifecycleChange({ status: 'working', progress: 0.3, phase: 'transcoding', error: null }) })
    expect(activity.textContent).toBe('Preview · transcoding')
    expect(Boolean(desktopLink())).toBe(platform === 'web')
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('30')
    const comparison = screen.getByRole('button', { name: 'Comparison slider' })
    expect(comparison.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(comparison)
    expect(comparison.getAttribute('aria-pressed')).toBe('false')
    expect(mocks.preview.mock.lastCall?.[0].comparisonEnabled).toBe(false)
    expect(mocks.process).not.toHaveBeenCalled()

    let finishExport!: (value: Blob) => void
    mocks.process.mockImplementationOnce((_inputs, _recipe, onProgress) => {
      onProgress(0.75, 'Encoding')
      return new Promise(resolve => { finishExport = resolve })
    })
    fireEvent.click(exportButton)
    await waitFor(() => expect(activity.textContent).toBe('Rendering export · encoding'))
    expect(mocks.process.mock.lastCall?.[1].comparison).toBe(platform === 'desktop')
    if (platform === 'web') {
      expect(desktopLink()?.getAttribute('href')).toBe('https://github.com/cbassuarez/dmosh/releases/latest')
      expect(desktopLink()?.getAttribute('target')).toBe('_blank')
    } else expect(desktopLink()).toBeNull()
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('75')
    await act(async () => { finishExport(new Blob(['rendered video'])) })
    await waitFor(() => expect(activity.textContent).toBe(platform === 'desktop' ? 'Export saved' : 'Download started'))
    expect(desktopLink()).toBeNull()
    if (platform === 'desktop') expect(mocks.invoke.mock.calls.some(([cmd]) => cmd === 'write_file')).toBe(true)
    else expect(downloads).toHaveLength(1)
  })

  it('keeps audio by default and navigates internal pages in the current tab', async () => {
    render(<MoshApp />)
    expect(screen.getByRole('button', { name: 'Keep audio' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('link', { name: 'about' }).getAttribute('target')).toBeNull()
    expect(screen.getByRole('link', { name: 'desktop build' }).getAttribute('target')).toBeNull()
    await importPhone()
    await downloadBrowser()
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
    await approveReplacement()
    await screen.findByText('replacement.mp4')
    expect(screen.queryByText('IMG_0456.MOV')).toBeNull()
  })

  it('preserves the last good file and its filename after edits and a failed render', async () => {
    render(<MoshApp />)
    await importPhone()
    const first = await downloadBrowser()
    expect(first.filename).toBe('dmosh-bloom-take-1.mp4')

    fireEvent.click(screen.getByRole('button', { name: 'P-frame shuffle' }))
    expect(downloads).toEqual([first])
    expect(screen.queryByLabelText('Export details')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'current · 1' }))
    expect(screen.getByLabelText('Export details').textContent).toContain('P-frame duplication')
    fireEvent.click(screen.getByRole('button', { name: 'Back to preview' }))

    let fail!: (error: Error) => void
    mocks.process.mockReturnValueOnce(new Promise<Blob>((_resolve, reject) => { fail = reject }))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    expect(downloads).toEqual([first])
    expect(mocks.preview.mock.lastCall?.[0].enabled).toBe(false)
    await act(async () => { fail(new Error('Unsupported video')) })
    expect(screen.getByText('Unsupported video')).toBeTruthy()
    expect(downloads).toEqual([first])
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(first.url)
    fireEvent.click(screen.getByRole('button', { name: 'current · 1' }))
    expect(await downloadBrowser()).toEqual(first)
    expect(mocks.process).toHaveBeenCalledTimes(2)
    expect(logged).toHaveBeenCalled()
  })

  it('keeps a preferred take, compares both actual URLs, and downloads the selected take', async () => {
    render(<MoshApp />)
    await importPhone()
    expect(mocks.preview.mock.lastCall?.[0]).toMatchObject({ effect: 'bloom', intensity: 0, compression: 8 })
    const first = await downloadBrowser()
    fireEvent.click(screen.getByRole('button', { name: 'keep current' }))
    expect(screen.getByRole('button', { name: 'kept' }).hasAttribute('disabled')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'P-frame shuffle' }))
    const second = await downloadBrowser()
    expect(second.url).not.toBe(first.url)
    expect(second.filename).toBe('dmosh-shuffle-take-2.mp4')
    expect(mocks.process.mock.calls[0][1]).toMatchObject({ effect: 'bloom', intensity: 0, compression: 8, comparison: false })
    expect(mocks.process.mock.calls[1][1]).toMatchObject({ effect: 'shuffle', intensity: 2 / 7, compression: 8 })
    expect(Object.isFrozen(mocks.process.mock.calls[0][1])).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'compare' }))
    expect(screen.getByLabelText('Kept take comparison').getAttribute('src')).toBe(first.url)
    expect(screen.getByLabelText('Current take comparison').getAttribute('src')).toBe(second.url)
    fireEvent.click(screen.getByRole('button', { name: 'kept · 1' }))
    expect(await downloadBrowser()).toEqual(first)
    fireEvent.click(screen.getByRole('button', { name: 'current · 2' }))
    expect(await downloadBrowser()).toEqual(second)
    expect(mocks.process).toHaveBeenCalledTimes(2)
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(first.url)
  })

  it('shares the decoded source interval between preview and export, with trimming off by default', async () => {
    render(<MoshApp />)
    await importPhone()
    const trim = screen.getByRole('checkbox', { name: 'Trim export to selection' }) as HTMLInputElement
    expect(trim.disabled).toBe(true)
    expect(trim.checked).toBe(false)
    expect(mocks.preview.mock.lastCall?.[0].frameRange).toEqual({ in: 0, out: 250 })
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Section in' }), { target: { value: '17' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Section out' }), { target: { value: '18' } })
    expect(mocks.timeline).toHaveBeenCalledOnce()
    expect(mocks.preview.mock.lastCall?.[0]).toMatchObject({ frameRange: { in: 17, out: 18 }, trimToFrameRange: false })
    expect(mocks.preview.mock.lastCall?.[0].seekTime).toBeCloseTo(17 / 24 + 0.01)
    expect(trim.disabled).toBe(false)
    await downloadBrowser()
    expect(mocks.process.mock.lastCall?.[1]).toMatchObject({ frameRange: { in: 17, out: 18 }, trimToFrameRange: false })
    expect(mocks.process.mock.lastCall?.[1].trim).toBeUndefined()

    fireEvent.click(trim)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Invert section' }))
    const cropped = { frameRange: { in: 17, out: 18, invert: true }, trimToFrameRange: true }
    expect(mocks.preview.mock.lastCall?.[0]).toMatchObject(cropped)
    expect(mocks.preview.mock.lastCall?.[0].sectionStart).toBeCloseTo(17 / 24 + 0.01)
    await downloadBrowser()
    expect(mocks.process.mock.lastCall?.[1]).toMatchObject(cropped)
    expect(Object.isFrozen(mocks.process.mock.lastCall?.[1].frameRange)).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'whole clip' }))
    expect(trim.checked).toBe(false)
    expect(trim.disabled).toBe(true)
    expect(mocks.preview.mock.lastCall?.[0]).toMatchObject({ frameRange: { in: 0, out: 250 }, trimToFrameRange: false })
  })

  it('accepts one source frame at either end of the clip', async () => {
    render(<MoshApp />)
    await importPhone()
    const inFrame = screen.getByRole('spinbutton', { name: 'Section in' }) as HTMLInputElement
    const outFrame = screen.getByRole('spinbutton', { name: 'Section out' }) as HTMLInputElement
    fireEvent.change(outFrame, { target: { value: '1' } })
    expect(mocks.preview.mock.lastCall?.[0].frameRange).toEqual({ in: 0, out: 1 })
    await downloadBrowser()
    expect(mocks.process.mock.lastCall?.[1].frameRange).toEqual({ in: 0, out: 1 })

    fireEvent.change(outFrame, { target: { value: '250' } })
    fireEvent.change(inFrame, { target: { value: '249' } })
    expect(mocks.preview.mock.lastCall?.[0].frameRange).toEqual({ in: 249, out: 250 })
    await downloadBrowser()
    expect(mocks.process.mock.lastCall?.[1].frameRange).toEqual({ in: 249, out: 250 })
  })

  it('describes the mask without allowing setup before a clip is loaded', async () => {
    await act(async () => { render(<MoshApp />) })
    const mask = screen.getByRole('button', { name: 'Mask effect' })
    const help = document.getElementById(mask.getAttribute('aria-describedby')!)
    expect(mask.getAttribute('aria-disabled')).toBe('true')
    expect(help?.getAttribute('role')).toBe('tooltip')
    expect(help?.textContent).toContain('Limit the effect to a drawn area or tracked subject.')
    fireEvent.click(mask)
    expect(screen.queryByRole('dialog', { name: 'Fixture mask editor' })).toBeNull()
  })

  it('gives the mask and side-by-side keys the same key style and tooltip', async () => {
    await act(async () => { render(<MoshApp />) })
    const keys = [screen.getByRole('button', { name: 'Mask effect' }), screen.getByRole('button', { name: 'Comparison slider' })]
    for (const key of keys) {
      expect(key.classList.contains('gel-key')).toBe(true)
      expect(key.querySelector('.gel-key-cap .gel-symbol')).toBeTruthy()
      expect(key.hasAttribute('title')).toBe(false)
      const tip = document.getElementById(key.getAttribute('aria-describedby')!)
      expect(tip?.getAttribute('role')).toBe('tooltip')
      expect(tip?.className).toBe(document.getElementById(keys[0].getAttribute('aria-describedby')!)?.className)
    }
    const comparison = keys[1]
    expect(document.getElementById(comparison.getAttribute('aria-describedby')!)?.textContent).toBe('Show the effect preview only.')
    fireEvent.click(comparison)
    expect(document.getElementById(comparison.getAttribute('aria-describedby')!)?.textContent).toBe('Show the source and effect preview side by side.')
  })

  it('bypasses an inverted mask without losing it or remapping it after a Section edit', async () => {
    render(<MoshApp />)
    await importPhone()
    const mask = screen.getByRole('button', { name: 'Mask effect' })
    expect(mask.getAttribute('aria-disabled')).toBe('false')
    expect(mask.getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(mask)
    expect(mocks.preview.mock.lastCall?.[0].enabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Apply fixture area' }))
    expect(mask.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Invert mask' }))
    const saved = mocks.preview.mock.lastCall?.[0].mask
    expect(saved).toMatchObject({ kind: 'rectangle', invert: true })

    fireEvent.click(mask)
    expect(mask.getAttribute('aria-pressed')).toBe('false')
    expect(mocks.preview.mock.lastCall?.[0].mask).toBeUndefined()
    expect(screen.getByRole('button', { name: 'Edit mask' })).toBeTruthy()
    expect((screen.getByRole('checkbox', { name: 'Invert mask' }) as HTMLInputElement).disabled).toBe(true)
    await downloadBrowser()
    expect(mocks.process.mock.lastCall?.[1].mask).toBeUndefined()

    fireEvent.change(screen.getByRole('spinbutton', { name: 'Section in' }), { target: { value: '4' } })
    fireEvent.click(mask)
    expect(mask.getAttribute('aria-pressed')).toBe('true')
    expect(mocks.preview.mock.lastCall?.[0].mask).toBe(saved)
    await downloadBrowser()
    expect(mocks.process.mock.lastCall?.[1].mask).toEqual(saved)
  })

  it('keeps the same preview mounted across output, kept and comparison views', async () => {
    render(<MoshApp />)
    await importPhone()
    const preview = screen.getByTestId('effect-preview')
    expect(preview.getAttribute('data-active')).toBe('true')
    expect(screen.queryByRole('button', { name: /^(back to )?preview$/i })).toBeNull()
    expect(screen.queryByRole('button', { name: 'source' })).toBeNull()
    await downloadBrowser()
    expect(screen.getByTestId('effect-preview')).toBe(preview)
    expect(preview.getAttribute('data-active')).toBe('false')
    expect(preview.closest('[aria-hidden="true"]')).toBeTruthy()
    expect(screen.getByLabelText('Export details')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to preview' }))
    expect(screen.getByTestId('effect-preview')).toBe(preview)
    expect(preview.getAttribute('data-active')).toBe('true')
    expect(screen.queryByLabelText('Export details')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Motion lens' }))
    await downloadBrowser()
    fireEvent.click(screen.getByRole('button', { name: 'kept · 1' }))
    expect(screen.getByTestId('effect-preview')).toBe(preview)
    fireEvent.click(screen.getByRole('button', { name: 'compare' }))
    expect(screen.getByTestId('effect-preview')).toBe(preview)
    expect(preview.getAttribute('data-active')).toBe('false')
  })

  it('remembers actual units per effect and keeps codec compression independent', async () => {
    render(<MoshApp />)
    expect(screen.queryByRole('slider', { name: 'Amount' })).toBeNull()
    const repetition = screen.getByRole('slider', { name: 'Frame repetition' }) as HTMLInputElement
    expect([repetition.min, repetition.max, repetition.step, repetition.value]).toEqual(['2', '5', '1', '2'])
    fireEvent.change(repetition, { target: { value: '3' } })
    const compressionSection = screen.getByText('Codec compression', { selector: 'summary' })
    fireEvent.click(compressionSection)
    const compressionSlider = document.querySelector('input[aria-label="Codec compression"]')!
    fireEvent.change(compressionSlider, { target: { value: '6' } })
    fireEvent.click(screen.getByRole('button', { name: 'P-frame shuffle' }))
    expect((screen.getByRole('slider', { name: 'Shuffle group size' }) as HTMLInputElement).value).toBe('6')
    fireEvent.change(screen.getByRole('slider', { name: 'Shuffle group size' }), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: 'P-frame duplication' }))
    expect((screen.getByRole('slider', { name: 'Frame repetition' }) as HTMLInputElement).value).toBe('3')
    fireEvent.click(screen.getByRole('button', { name: 'P-frame shuffle' }))
    expect((screen.getByRole('slider', { name: 'Shuffle group size' }) as HTMLInputElement).value).toBe('3')
    await importPhone()
    await downloadBrowser()
    expect(mocks.process.mock.calls[0][1]).toMatchObject({ effect: 'shuffle', intensity: 5 / 7, compression: 6 })
    fireEvent.click(screen.getByRole('button', { name: 'Residual sort' }))
    await downloadBrowser()
    expect(mocks.process.mock.calls[1][1]).toMatchObject({ effect: 'sort', compression: 6 })
  })

  it('starts Motion lens on gray and forwards black mode to its preview and export', async () => {
    render(<MoshApp />)
    expect(screen.queryByRole('checkbox', { name: 'Black background' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Motion lens' }))
    const background = screen.getByRole('checkbox', { name: 'Black background' }) as HTMLInputElement
    expect(background.checked).toBe(false)
    await importPhone()
    expect(mocks.preview.mock.lastCall?.[0].motionBlackBackground).toBe(false)
    await downloadBrowser()
    expect(mocks.process.mock.lastCall?.[1].motionBlackBackground).toBe(false)
    expect(screen.getByLabelText('Export details').textContent).toContain('gray background')

    fireEvent.click(background)
    expect(background.checked).toBe(true)
    expect(mocks.preview.mock.lastCall?.[0]).toMatchObject({ motionBlackBackground: true, active: true })
    await downloadBrowser()
    expect(mocks.process.mock.lastCall?.[1].motionBlackBackground).toBe(true)
    expect(screen.getByLabelText('Export details').textContent).toContain('black background')
  })

  it('serializes export shortcuts and downloads a matching preview recipe again without rendering twice', async () => {
    let finish!: (blob: Blob) => void
    mocks.process.mockReturnValueOnce(new Promise<Blob>(resolve => { finish = resolve }))
    render(<MoshApp />)
    await importPhone()
    expect(mocks.process).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    expect(mocks.process).toHaveBeenCalledOnce()
    expect(downloads).toHaveLength(0)
    await act(async () => finish(new Blob(['finished'])))
    const first = downloads[0]
    expect(first.filename).toBe('dmosh-bloom-take-1.mp4')
    fireEvent.click(screen.getByRole('button', { name: 'Back to preview' }))
    expect(await downloadBrowser()).toEqual(first)
    expect(mocks.process).toHaveBeenCalledOnce()
  })

  it('previews another shuffle seed without making a full take until Download', async () => {
    render(<MoshApp />)
    await importPhone()
    fireEvent.click(screen.getByRole('button', { name: 'P-frame shuffle' }))
    await downloadBrowser()
    const originalSeed = mocks.process.mock.calls[0][1].seed
    vi.spyOn(Math, 'random').mockReturnValue(0.25)
    fireEvent.click(screen.getByRole('button', { name: 'variation' }))
    expect(mocks.preview.mock.lastCall?.[0].active).toBe(true)
    expect(mocks.process).toHaveBeenCalledOnce()
    expect(downloads).toHaveLength(1)
    await downloadBrowser()
    expect(mocks.process.mock.lastCall?.[1].seed).not.toBe(originalSeed)
  })

  it('requires both transition clips and renders a replacement B even if the filename is identical', async () => {
    render(<MoshApp />)
    await importPhone()
    fireEvent.click(screen.getByRole('button', { name: 'I-frame removal' }))
    expect((screen.getByRole('slider', { name: 'Removal window' }) as HTMLInputElement).valueAsNumber).toBe(25)
    const action = () => screen.getByRole('button', { name: 'Download' }) as HTMLButtonElement
    expect(action().disabled).toBe(true)
    const picker = screen.getByLabelText('Browse clip B')
    const clipB = new File(['take one'], 'b.mp4', { type: 'video/mp4' })
    fireEvent.change(picker, { target: { files: [clipB] } })
    expect(mocks.process).not.toHaveBeenCalled()
    const first = await downloadBrowser()
    expect(mocks.process.mock.calls[0][1]).toMatchObject({ effect: 'transition', intensity: 0.25 })
    fireEvent.click(screen.getByRole('button', { name: 'Back to preview' }))
    expect(await downloadBrowser()).toEqual(first)
    const replacement = new File(['take two'], 'b.mp4', { type: 'video/mp4' })
    fireEvent.change(picker, { target: { files: [replacement] } })
    await approveReplacement()
    const next = await downloadBrowser()
    expect(next.url).not.toBe(first.url)
    expect(mocks.process).toHaveBeenCalledTimes(2)
    expect(mocks.process.mock.calls[0][0][1]).toBe(clipB)
    expect(mocks.process.mock.calls[1][0][1]).toBe(replacement)
  })

  it('protects failed desktop writes for kept and current takes and retries each without another render', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true })
    let failWrites = true
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === 'write_file' && failWrites) throw new Error('Disk is full')
      return command === 'updater_enabled' ? true : { mode: 'licensed', remaining: 0 }
    })
    render(<MoshApp />)
    await screen.findByRole('button', { name: 'Install and restart' })
    await importPhone()
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    await screen.findByText('Disk is full')
    fireEvent.click(screen.getByRole('button', { name: 'keep current' }))
    fireEvent.click(screen.getByRole('button', { name: 'P-frame shuffle' }))
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    await screen.findByRole('button', { name: 'current · 2' })
    await screen.findByText('Disk is full')
    expect(installButton().disabled).toBe(true)

    failWrites = false
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    await waitFor(() => expect(screen.getByRole('status', { name: 'Editor activity' }).textContent).toBe('Export saved'))
    expect(installButton().disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'kept · 1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    await waitFor(() => expect(installButton().disabled).toBe(false))
    expect(mocks.save.mock.calls.map(([options]) => options.defaultPath)).toEqual([
      'dmosh-bloom-take-1.mp4', 'dmosh-shuffle-take-2.mp4', 'dmosh-shuffle-take-2.mp4', 'dmosh-bloom-take-1.mp4',
    ])
    expect(mocks.process).toHaveBeenCalledTimes(2)
  })

  it('can save a completed take after its render uses the final desktop trial credit', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true })
    let failWrite = true
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === 'updater_enabled') return false
      if (command === 'license_status') return mocks.process.mock.calls.length
        ? { mode: 'expired', remaining: 0 }
        : { mode: 'trial', remaining: 1 }
      if (command === 'write_file' && failWrite) throw new Error('Disk is full')
    })
    render(<MoshApp />)
    await importPhone()
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    await screen.findByText('Disk is full')
    failWrite = false
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    await waitFor(() => expect(screen.getByRole('status', { name: 'Editor activity' }).textContent).toBe('Export saved'))
    expect(mocks.process).toHaveBeenCalledOnce()
    expect(mocks.invoke.mock.calls.filter(([command]) => command === 'write_file')).toHaveLength(2)
  })
})

describe('window imports', () => {
  const incoming = () => new File(['local clip'], 'incoming.MOV', { type: '' })
  it('uses a single measured readout, releases a stalled import and retries only on request', async () => {
    const file = incoming()
    let reject!: (reason: Error) => void
    mocks.timeline.mockImplementationOnce((_file, _signal, onPhase) => {
      onPhase('Preparing clip', 0.421)
      return new Promise((_resolve, fail) => { reject = fail })
    })
    render(<MoshApp />)
    dropFile(file)
    expect(screen.getAllByText(/Preparing clip/)).toHaveLength(1)
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42')
    await act(async () => { reject(new DOMException('Stopped', 'SourceStalledError')) })
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.getByRole('button', { name: 'Download' })).toHaveProperty('disabled', true)
    expect(mocks.preview.mock.lastCall?.[0].enabled).toBe(false)
    expect(mocks.timeline).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByRole('spinbutton', { name: 'Section in' })
    expect(mocks.timeline).toHaveBeenCalledTimes(2)
    expect(mocks.timeline.mock.lastCall?.[0]).toBe(file)
    expect(screen.getByRole('button', { name: 'Download' })).toHaveProperty('disabled', false)
  })

  it.each(['drop', 'picker'])('hands the first %s straight to the preview while the timeline is still pending', async method => {
    const file = incoming()
    let finish!: (data: unknown) => void
    mocks.timeline.mockImplementationOnce((_file, _signal, onPhase) => {
      onPhase('Preparing clip')
      return new Promise(resolve => { finish = resolve })
    })
    render(<MoshApp />)
    if (method === 'drop') dropFile(file)
    else fireEvent.change(screen.getByLabelText('Browse video'), { target: { files: [file] } })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByText(file.name)).toBeTruthy()
    expect(screen.getByRole('status', { name: 'Editor activity' }).textContent).toBe('Preparing clip')
    expect(screen.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false)
    expect(screen.getAllByText(/Preparing clip/)).toHaveLength(1)
    expect(mocks.preview.mock.lastCall?.[0].clipA).toBe(file)
    expect(mocks.preview.mock.lastCall?.[0].preparingSource).toBe(true)
    await act(async () => { finish({ timestamps: [0, 0.04], endTime: 0.08, width: 16, height: 16 }) })
    expect(mocks.timeline).toHaveBeenCalledOnce()
    expect(mocks.preview.mock.lastCall?.[0]).toMatchObject({ enabled: true, frameRange: { in: 0, out: 2 } })
  })

  it('accepts just one video and ignores non-file drags, directories and empty files', async () => {
    render(<MoshApp />)
    expect(fireEvent.drop(window, { dataTransfer: { types: ['text/plain'], files: [] } })).toBe(true)
    expect(fireEvent.drop(window, { dataTransfer: { types: ['text/uri-list'], files: [] } })).toBe(false)
    expect(fireEvent.drop(window, { dataTransfer: { types: ['Files'], files: [incoming(), incoming()] } })).toBe(false)
    expect(screen.getByRole('alert').textContent).toContain('one video')
    fireEvent.drop(window, { dataTransfer: { types: ['Files'], files: [incoming()],
      items: [{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) }] } })
    fireEvent.drop(window, { dataTransfer: { types: ['Files'], files: [incoming()],
      items: [{ kind: 'file', webkitGetAsEntry: () => { throw new Error('unavailable') } }] } })
    expect(screen.getByRole('alert').textContent).toContain('Couldn’t open')
    expect(dropFile(new File([], 'empty.mp4'))).toBe(false)
    expect(dropFile(new File(['image'], 'picture.jpg', { type: 'image/jpeg' }))).toBe(false)
    expect(mocks.timeline).not.toHaveBeenCalled()
    expect(screen.getByText('no clip loaded')).toBeTruthy()
    await act(async () => { dropFile(incoming()) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('incoming.MOV')).toBeTruthy()
    expect(mocks.timeline).toHaveBeenCalledOnce()
  })

  it('clears the drag highlight when leaving, blurring or completing the drag', () => {
    render(<MoshApp />)
    const event = { dataTransfer: { types: ['Files'], files: [] } }
    for (const leave of [fireEvent.dragLeave, fireEvent.blur, fireEvent.dragEnd]) {
      expect(fireEvent.dragOver(window, event)).toBe(false)
      expect(screen.getByText('Drop a video')).toBeTruthy()
      leave(window)
      expect(screen.queryByText('Drop a video')).toBeNull()
    }
  })

  it('protects the mask, frame selection and saved take when validation fails or the dialog is canceled', async () => {
    render(<MoshApp />)
    await importPhone()
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Section in' }), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Mask effect' }))
    expect(dropFile(incoming())).toBe(false)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    fireEvent.click(screen.getByText('Apply fixture area'))
    const take = await downloadBrowser()
    fireEvent.click(screen.getByRole('button', { name: 'Back to preview' }))
    const before = mocks.preview.mock.lastCall?.[0]
    expect(before.mask).toBeDefined()
    dropFile(incoming())
    expect(screen.getByRole('alertdialog').textContent).toContain('clears its section and mask')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(mocks.timeline).toHaveBeenCalledOnce()
    for (const invalid of [() => Promise.reject(new Error('unreadable')), async () => ({ timestamps: [0], width: 1, height: 1, endTime: 1 })]) {
      mocks.timeline.mockImplementationOnce(invalid)
      dropFile(incoming())
      await approveReplacement()
      expect(screen.getByRole('alert').textContent).toContain('Couldn’t read')
      expect(mocks.preview.mock.lastCall?.[0]).toMatchObject({ clipA: before.clipA, frameRange: before.frameRange, mask: before.mask })
    }
    expect(await downloadBrowser()).toEqual(take)
    expect(mocks.process).toHaveBeenCalledOnce()
    dropFile(incoming())
    await approveReplacement()
    expect(mocks.preview.mock.lastCall?.[0]).toMatchObject({ mask: undefined, frameRange: { in: 0, out: 250 } })
    expect(screen.getByRole('button', { name: 'current · 1' })).toBeTruthy()
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(take.url)
  })

  it.each(['Cancel', 'Escape'])('cancels a pending decode via %s and ignores overlapping drops and late completion', async method => {
    render(<MoshApp />)
    await importPhone()
    let resolve!: (data: unknown) => void
    mocks.timeline.mockReturnValueOnce(new Promise(done => { resolve = done }))
    dropFile(incoming())
    expect(dropFile(new File(['second'], 'second.mp4'))).toBe(false)
    await approveReplacement()
    const signal = mocks.timeline.mock.lastCall?.[1]
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect((screen.getByRole('button', { name: 'Download' }) as HTMLButtonElement).disabled).toBe(true)
    expect(dropFile(new File(['third'], 'third.mp4'))).toBe(false)
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    expect(mocks.process).not.toHaveBeenCalled()
    expect(mocks.timeline).toHaveBeenCalledTimes(2)
    if (method === 'Escape') fireEvent.keyDown(window, { key: 'Escape' })
    else fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(signal.aborted).toBe(true)
    await act(async () => { resolve({ timestamps: [0, 1], endTime: 2, width: 1, height: 1 }) })
    expect(mocks.preview.mock.lastCall?.[0].clipA.name).toBe('IMG_0456.MOV')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not open a replacement or consume a render during export', async () => {
    let finish!: (blob: Blob) => void
    mocks.process.mockReturnValueOnce(new Promise<Blob>(resolve => { finish = resolve }))
    render(<MoshApp />)
    await importPhone()
    fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    expect(dropFile(incoming())).toBe(false)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await act(async () => finish(new Blob(['finished'])))
    expect(mocks.process).toHaveBeenCalledOnce()
    expect(mocks.timeline).toHaveBeenCalledOnce()
    expect(downloads).toHaveLength(1)
  })

  it('guards native menu actions and preserves the edit when the desktop decoder rejects a replacement', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true })
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === 'stage_source') return 'staged-mov'
      if (command === 'check_source') throw new Error('No video')
      if (command === 'license_status') return { mode: 'trial', remaining: 1 }
    })
    render(<MoshApp />)
    await importPhone()
    const picker = vi.spyOn(HTMLInputElement.prototype, 'click')
    const video = incoming()
    Object.defineProperty(video, 'arrayBuffer', { value: async () => new ArrayBuffer(16) })
    dropFile(video)
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    mocks.menu({ payload: 'open' })
    mocks.menu({ payload: 'export' })
    expect(picker).not.toHaveBeenCalled()
    expect(mocks.save).not.toHaveBeenCalled()
    await approveReplacement()
    expect((await screen.findByRole('alert')).textContent).toContain('Couldn’t read')
    expect(mocks.invoke).toHaveBeenCalledWith('check_source', { id: 'staged-mov' })
    expect(mocks.invoke).toHaveBeenCalledWith('release_source', { id: 'staged-mov' })
    expect(mocks.timeline).toHaveBeenCalledOnce()
    expect(mocks.process).not.toHaveBeenCalled()
    expect(mocks.preview.mock.lastCall?.[0].clipA.name).toBe('IMG_0456.MOV')
  })
})
