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

async function renderResult() {
  render(<MoshApp />)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Install and restart' })).toBeTruthy())
  const input = document.querySelector('input[type=file]')!
  fireEvent.change(input, { target: { files: [new File(['clip'], 'clip.mp4', { type: 'video/mp4' })] } })
  await screen.findByRole('spinbutton', { name: 'Section in' })
  fireEvent.click(screen.getByRole('button', { name: 'Mosh' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'save…' })).toBeTruthy())
}

describe('safe installation with real desktop app state', () => {
  it('keeps an unsaved result protected when the native Save dialog is cancelled', async () => {
    mocks.save.mockResolvedValue(null)
    await renderResult()
    expect((screen.getByRole('button', { name: 'Install and restart' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'save…' }))
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce())
    await act(async () => {})
    expect(mocks.invoke.mock.calls.some(([command]) => command === 'write_file')).toBe(false)
    expect((screen.getByRole('button', { name: 'Install and restart' }) as HTMLButtonElement).disabled).toBe(true)
    expect(mocks.install).not.toHaveBeenCalled()
  })

  it('unblocks installation only after the chosen file is written successfully', async () => {
    mocks.save.mockResolvedValue('/tmp/result.mp4')
    let finishSave!: () => void
    const written = new Promise<void>((resolve) => { finishSave = resolve })
    mocks.invoke.mockImplementation(async (command: string) => command === 'write_file' ? written : command === 'updater_enabled' ? true : { mode: 'licensed', remaining: 0 })
    await renderResult()
    fireEvent.click(screen.getByRole('button', { name: 'save…' }))
    await waitFor(() => expect(mocks.invoke.mock.calls.some(([command]) => command === 'write_file')).toBe(true))
    expect((screen.getByRole('button', { name: 'Install and restart' }) as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { finishSave() })
    await waitFor(() => expect((screen.getByRole('button', { name: 'Install and restart' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Install and restart' }))
    expect(mocks.install).toHaveBeenCalledOnce()
    await act(async () => { mocks.menu({ payload: 'mosh' }); mocks.menu({ payload: 'save' }); mocks.menu({ payload: 'open' }) })
    expect(mocks.process).toHaveBeenCalledOnce()
    expect(mocks.save).toHaveBeenCalledOnce()
  })

  it('keeps a failed save protected and permits explicit reset before installation', async () => {
    mocks.save.mockResolvedValue('/tmp/result.mp4')
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === 'write_file') throw new Error('Disk is full')
      return command === 'updater_enabled' ? true : { mode: 'licensed', remaining: 0 }
    })
    await renderResult()
    fireEvent.click(screen.getByRole('button', { name: 'save…' }))
    await waitFor(() => expect(screen.getByText('Disk is full')).toBeTruthy())
    expect((screen.getByRole('button', { name: 'Install and restart' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'reset' }))
    expect((screen.getByRole('button', { name: 'Install and restart' }) as HTMLButtonElement).disabled).toBe(false)
  })
})
