// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDesktopUpdates } from './useDesktopUpdates'
import { useLatestRelease } from './useLatestRelease'
import UpdateNotice from './UpdateNotice'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), check: vi.fn(), relaunch: vi.fn(), getVersion: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/app', () => ({ getVersion: mocks.getVersion }))
vi.mock('@tauri-apps/plugin-updater', () => ({ check: mocks.check }))
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: mocks.relaunch }))

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  mocks.invoke.mockResolvedValue(true)
  mocks.getVersion.mockResolvedValue('0.2.2')
  mocks.check.mockResolvedValue(null)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); Reflect.deleteProperty(window, '__TAURI_INTERNALS__') })

describe('desktop update React integration', () => {
  it('does not access a native updater in the browser', async () => {
    const { result } = renderHook(() => useDesktopUpdates(false, () => null))
    await act(async () => { result.current.check() })
    expect(mocks.invoke).not.toHaveBeenCalled()
    expect(mocks.check).not.toHaveBeenCalled()
  })

  it('checks once at startup, schedules a bounded periodic check, and clears its timer on unmount', async () => {
    const interval = vi.spyOn(window, 'setInterval')
    const clear = vi.spyOn(window, 'clearInterval')
    const { result, unmount } = renderHook(() => useDesktopUpdates(true, () => null))
    await waitFor(() => expect(result.current.state.phase).toBe('current'))
    expect(mocks.check).toHaveBeenCalledOnce()
    expect(interval).toHaveBeenCalledWith(expect.any(Function), 6 * 60 * 60 * 1000)
    await act(async () => { (interval.mock.calls[0][0] as () => void)() })
    await waitFor(() => expect(mocks.check).toHaveBeenCalledTimes(2))
    unmount()
    expect(clear).toHaveBeenCalledWith(interval.mock.results[0].value)
  })

  it('uses the latest safety guard and locks before a second event can start work', async () => {
    const install = vi.fn(() => new Promise<void>(() => {}))
    const close = vi.fn(async () => {})
    mocks.check.mockResolvedValue({ version: '0.2.3', download: vi.fn(async () => {}), install, close })
    const { result, rerender } = renderHook(({ reason }) => useDesktopUpdates(true, () => reason), { initialProps: { reason: 'Save first' as string | null } })
    await waitFor(() => expect(result.current.state.phase).toBe('ready'))
    act(() => result.current.install())
    expect(install).not.toHaveBeenCalled()
    rerender({ reason: null })
    act(() => {
      result.current.install()
      expect(result.current.isInstalling()).toBe(true)
      result.current.install()
    })
    expect(install).toHaveBeenCalledOnce()
  })

  it('displays the installed version instead of a cached newer release, without querying GitHub', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true })
    localStorage.setItem('dmosh:latest-release', JSON.stringify({ tag: 'v99.0.0', at: Date.now() }))
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const { result } = renderHook(() => useLatestRelease())
    await waitFor(() => expect(result.current).toBe('v0.2.2'))
    expect(fetch).not.toHaveBeenCalled()
  })

  it('shows an install blocker and makes deferred downloads recoverable from the manual control', () => {
    const onInstall = vi.fn()
    const onDismiss = vi.fn()
    render(<UpdateNotice state={{ phase: 'ready', enabled: true, visible: true, downloaded: 100, version: '0.2.3' }} blockReason="Save your result before restarting." onInstall={onInstall} onDismiss={onDismiss} onCheck={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Install and restart' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(screen.getByRole('status').textContent).toMatch(/Save your result/)
    fireEvent.click(button)
    expect(onInstall).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Later' }))
    expect(onDismiss).toHaveBeenCalledOnce()
  })

  it('renders release notes as text, including untrusted HTML', () => {
    render(<UpdateNotice state={{ phase: 'ready', enabled: true, visible: true, downloaded: 0, version: '0.2.3', notes: '<img src=x onerror=alert(1)>' }} blockReason={null} onInstall={vi.fn()} onDismiss={vi.fn()} onCheck={vi.fn()} />)
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy()
    expect(document.querySelector('img')).toBeNull()
  })
})
