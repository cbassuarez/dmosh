import { describe, expect, it, vi } from 'vitest'
import { DesktopUpdates, type PendingUpdate } from './desktopUpdates'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function setup() {
  const update: PendingUpdate = {
    version: '0.2.3', body: 'Fixes and improvements.',
    download: vi.fn(async (progress) => {
      progress({ event: 'Started', data: { contentLength: 100 } })
      progress({ event: 'Progress', data: { chunkLength: 25 } })
      progress({ event: 'Finished' })
    }),
    install: vi.fn(async () => {}), close: vi.fn(async () => {}),
  }
  const dependencies = { enabled: vi.fn(async () => true), check: vi.fn(async (): Promise<PendingUpdate | null> => update), relaunch: vi.fn(async () => {}) }
  return { update, dependencies, updates: new DesktopUpdates(dependencies) }
}

describe('desktop update ownership and recovery', () => {
  it('downloads without installing, then installs only on request', async () => {
    const { updates, update, dependencies } = setup()
    await updates.check()
    expect(updates.state).toMatchObject({ phase: 'ready', version: '0.2.3', downloaded: 25, total: 100 })
    expect(update.install).not.toHaveBeenCalled()
    await updates.install(() => null)
    expect(update.install).toHaveBeenCalledOnce()
    expect(dependencies.relaunch).toHaveBeenCalledOnce()
    expect(update.close).toHaveBeenCalledOnce()
  })

  it('never offers a download whose signature verification failed and retries from a fresh check', async () => {
    const { updates, update, dependencies } = setup()
    vi.mocked(update.download).mockRejectedValueOnce(new Error('invalid signature'))
    await updates.check()
    expect(updates.state.phase).toBe('error')
    expect(updates.state.message).toMatch(/verify/)
    expect(update.close).toHaveBeenCalledOnce()
    await updates.install(() => null)
    expect(update.install).not.toHaveBeenCalled()
    await updates.check(true)
    expect(dependencies.check).toHaveBeenCalledTimes(2)
    expect(updates.state.phase).toBe('ready')
  })

  it('recovers from a failed or interrupted update check', async () => {
    const { updates, dependencies } = setup()
    dependencies.check.mockRejectedValueOnce(new Error('network unavailable'))
    await updates.check()
    expect(updates.state).toMatchObject({ phase: 'error', visible: false })
    await updates.check(true)
    expect(updates.state.phase).toBe('ready')
  })

  it('serializes startup, periodic, and manual checks while downloading', async () => {
    const { updates, update, dependencies } = setup()
    const download = deferred<void>()
    vi.mocked(update.download).mockReturnValue(download.promise)
    const checking = updates.check()
    await vi.waitFor(() => expect(updates.state.phase).toBe('downloading'))
    await Promise.all([updates.check(true), updates.check(), updates.install(() => null)])
    expect(dependencies.check).toHaveBeenCalledOnce()
    expect(update.install).not.toHaveBeenCalled()
    download.resolve()
    await checking
    expect(updates.state.phase).toBe('ready')
  })

  it('acknowledges a manual request during an automatic check without issuing another request', async () => {
    const { updates, dependencies } = setup()
    const response = deferred<PendingUpdate | null>()
    dependencies.check.mockReturnValue(response.promise)
    const automatic = updates.check()
    await vi.waitFor(() => expect(dependencies.check).toHaveBeenCalledOnce())
    await updates.check(true)
    expect(updates.state).toMatchObject({ phase: 'checking', visible: true })
    response.resolve(null)
    await automatic
    expect(updates.state).toMatchObject({ phase: 'current', visible: true })
    expect(dependencies.check).toHaveBeenCalledOnce()
  })

  it.each(['processing', 'saving', 'unsaved result'])('retains the download while installation is blocked by %s', async (reason) => {
    const { updates, update } = setup()
    await updates.check()
    await updates.install(() => reason)
    expect(update.install).not.toHaveBeenCalled()
    expect(updates.state.phase).toBe('ready')
    await updates.install(() => null)
    expect(update.install).toHaveBeenCalledOnce()
  })

  it('locks immediately against duplicate installs', async () => {
    const { updates, update } = setup()
    await updates.check()
    const install = deferred<void>()
    vi.mocked(update.install).mockReturnValue(install.promise)
    const first = updates.install(() => null)
    expect(updates.isInstalling()).toBe(true)
    await updates.install(() => null)
    expect(update.install).toHaveBeenCalledOnce()
    install.resolve()
    await first
  })

  it('keeps Later deferred through download completion and periodic checks, until explicitly reopened', async () => {
    const { updates, update, dependencies } = setup()
    const download = deferred<void>()
    vi.mocked(update.download).mockReturnValue(download.promise)
    const checking = updates.check()
    await vi.waitFor(() => expect(updates.state.phase).toBe('downloading'))
    updates.dismiss()
    download.resolve()
    await checking
    await updates.check()
    expect(updates.state).toMatchObject({ phase: 'ready', visible: false })
    await updates.check(true)
    expect(updates.state.visible).toBe(true)
    expect(dependencies.check).toHaveBeenCalledOnce()
  })

  it('closes the resource after unmount during download without notifying or installing', async () => {
    const { updates, update } = setup()
    const download = deferred<void>()
    vi.mocked(update.download).mockReturnValue(download.promise)
    const listener = vi.fn()
    updates.subscribe(listener)
    const checking = updates.check()
    await vi.waitFor(() => expect(updates.state.phase).toBe('downloading'))
    updates.dispose()
    const calls = listener.mock.calls.length
    download.resolve()
    await checking
    expect(listener).toHaveBeenCalledTimes(calls)
    expect(update.close).toHaveBeenCalledOnce()
    expect(update.install).not.toHaveBeenCalled()
  })

  it('closes a retained update when disposed', async () => {
    const { updates, update } = setup()
    await updates.check()
    updates.dispose()
    expect(update.close).toHaveBeenCalledOnce()
  })

  it('does not request official artifacts for a self-built or unsupported package', async () => {
    const { updates, dependencies } = setup()
    dependencies.enabled.mockResolvedValue(false)
    await updates.check()
    expect(dependencies.check).not.toHaveBeenCalled()
    expect(updates.state).toMatchObject({ phase: 'disabled', visible: false })
    await updates.check(true)
    expect(updates.state.visible).toBe(true)
  })

  it('reports no newer version without showing an automatic-launch notice', async () => {
    const { updates, dependencies } = setup()
    dependencies.check.mockResolvedValue(null)
    await updates.check()
    expect(updates.state).toMatchObject({ phase: 'current', visible: false })
    await updates.check(true)
    expect(updates.state.visible).toBe(true)
  })

  it('releases a failed installer and starts a fresh check on retry', async () => {
    const { updates, update, dependencies } = setup()
    await updates.check()
    vi.mocked(update.install).mockRejectedValueOnce(new Error('access denied'))
    await updates.install(() => null)
    expect(updates.state.phase).toBe('error')
    expect(dependencies.relaunch).not.toHaveBeenCalled()
    expect(update.close).toHaveBeenCalledOnce()
    await updates.check(true)
    expect(dependencies.check).toHaveBeenCalledTimes(2)
  })

  it('does not reinstall when only relaunch failed after a successful install', async () => {
    const { updates, update, dependencies } = setup()
    await updates.check()
    dependencies.relaunch.mockRejectedValue(new Error('restart failed'))
    await updates.install(() => null)
    expect(updates.state).toMatchObject({ phase: 'installed', visible: true })
    expect(updates.state.message).toMatch(/Quit and reopen/)
    await updates.check(true)
    await updates.install(() => null)
    expect(update.install).toHaveBeenCalledOnce()
    expect(dependencies.check).toHaveBeenCalledOnce()
  })
})
