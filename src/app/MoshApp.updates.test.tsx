// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MoshApp from './MoshApp'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), check: vi.fn(), save: vi.fn(), install: vi.fn(), process: vi.fn(), menu: vi.fn(), unlisten: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.2.2' }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async (_event: string, callback: (event: { payload: string }) => void) => { mocks.menu.mockImplementation(callback); return mocks.unlisten } }))
vi.mock('@tauri-apps/plugin-updater', () => ({ check: mocks.check }))
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn(async () => {}) }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: mocks.save }))
vi.mock('../mosh/processQueue', () => ({ processMoshQueued: mocks.process }))
vi.mock('../mosh/sourceFrames', () => ({ inspectSourceTimeline: async () => ({ timestamps: [0], endTime: 0.04, width: 16, height: 16 }) }))
vi.mock('./EffectPreview', () => ({ default: () => <div>Preview</div> }))

beforeEach(() => {
  vi.resetAllMocks()
  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true })
  vi.stubGlobal('fetch', vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(4) })))
  let blob = 0
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => `blob:${++blob}`)
    static revokeObjectURL = vi.fn()
  })
  mocks.invoke.mockImplementation(async (command: string) => command === 'updater_enabled' ? true : command === 'license_status' ? { mode: 'licensed', remaining: 0 } : undefined)
  mocks.process.mockResolvedValue(new Blob(['video']))
  mocks.check.mockResolvedValue({ version: '0.2.3', download: vi.fn(async () => {}), install: mocks.install, close: vi.fn(async () => {}) })
  mocks.install.mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); Reflect.deleteProperty(window, '__TAURI_INTERNALS__') })

async function openDesktopEditor() {
  render(<MoshApp />)
  await screen.findByText('Install and restart', { selector: 'button' }, { timeout: 4000 })
  const input = document.querySelector('input[type=file]')!
  fireEvent.change(input, { target: { files: [new File(['clip'], 'clip.mp4', { type: 'video/mp4' })] } })
  await screen.findByRole('spinbutton', { name: 'Section in' })
}
const installButton = () => screen.getByRole('button', { name: 'Install and restart' }) as HTMLButtonElement
const exportFile = () => fireEvent.click(screen.getByRole('button', { name: 'Export' }))

describe('safe installation with real desktop app state', () => {
  it('locks during the native location picker and cancels without rendering, writing or consuming a take', async () => {
    let cancel!: (path: null) => void
    mocks.save.mockReturnValueOnce(new Promise<null>(resolve => { cancel = resolve }))
    await openDesktopEditor()
    await act(async () => { mocks.menu({ payload: 'export' }); mocks.menu({ payload: 'export' }) })
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce())
    expect(installButton().disabled).toBe(true)
    expect(mocks.process).not.toHaveBeenCalled()
    await act(async () => { cancel(null) })
    expect(mocks.process).not.toHaveBeenCalled()
    expect(mocks.invoke.mock.calls.some(([command]) => command === 'write_file')).toBe(false)
    expect(installButton().disabled).toBe(false)
    expect(mocks.install).not.toHaveBeenCalled()
    mocks.save.mockResolvedValue('/tmp/result.mp4')
    exportFile()
    await screen.findByRole('button', { name: 'current · 1' })
    expect(mocks.save.mock.calls.map(([options]) => options.defaultPath)).toEqual(['dmosh-bloom-take-1.mp4', 'dmosh-bloom-take-1.mp4'])
  })

  it('unblocks installation only after the chosen file is written successfully', async () => {
    mocks.save.mockResolvedValue('/tmp/result.mp4')
    let finishSave!: () => void
    const written = new Promise<void>((resolve) => { finishSave = resolve })
    mocks.invoke.mockImplementation(async (command: string) => command === 'write_file' ? written : command === 'updater_enabled' ? true : { mode: 'licensed', remaining: 0 })
    await openDesktopEditor()
    exportFile()
    await waitFor(() => expect(mocks.invoke.mock.calls.some(([command]) => command === 'write_file')).toBe(true))
    expect(installButton().disabled).toBe(true)
    await act(async () => { finishSave() })
    await waitFor(() => expect(installButton().disabled).toBe(false))
    fireEvent.click(installButton())
    expect(mocks.install).toHaveBeenCalledOnce()
    await act(async () => { mocks.menu({ payload: 'export' }); mocks.menu({ payload: 'save' }); mocks.menu({ payload: 'open' }) })
    expect(mocks.process).toHaveBeenCalledOnce()
    expect(mocks.save).toHaveBeenCalledOnce()
  })

  it('keeps a failed save protected and permits explicit reset before installation', async () => {
    mocks.save.mockResolvedValue('/tmp/result.mp4')
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === 'write_file') throw new Error('Disk is full')
      return command === 'updater_enabled' ? true : { mode: 'licensed', remaining: 0 }
    })
    await openDesktopEditor()
    exportFile()
    await screen.findByText('Disk is full')
    expect(installButton().disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'reset' }))
    expect(installButton().disabled).toBe(false)
  })
})
