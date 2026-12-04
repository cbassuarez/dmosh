import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ datamosh: vi.fn(), scope: vi.fn(), native: vi.fn(), server: vi.fn(), createServer: vi.fn() }))
vi.mock('./datamosh', () => ({ datamosh: mocks.datamosh }))
vi.mock('./ffmpeg', () => ({ withFfmpegJob: mocks.scope }))
vi.mock('./tauriBackend', () => ({ tauriBackend: { process: mocks.native } }))
vi.mock('./serverBackend', () => ({ createServerBackend: mocks.createServer }))

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  vi.stubEnv('VITE_MOSH_SERVER', '')
  mocks.scope.mockImplementation(async (_options, render: () => Promise<Blob>) => render())
  mocks.datamosh.mockResolvedValue(new Blob(['browser']))
  mocks.native.mockResolvedValue(new Blob(['native']))
  mocks.server.mockResolvedValue(new Blob(['server']))
  mocks.createServer.mockReturnValue({ process: mocks.server })
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('preview cancellation routing', () => {
  it('passes the preview signal into browser ownership only', async () => {
    const { activeBackend } = await import('./backend')
    const controller = new AbortController()
    const options = { effect: 'bloom' as const, preview: true }
    await activeBackend.process([], options, undefined, controller.signal)
    expect(mocks.scope).toHaveBeenCalledWith({ preview: true, signal: controller.signal }, expect.any(Function))
    expect(mocks.datamosh).toHaveBeenCalledWith([], options, undefined)
  })

  it('keeps native rendering outside the browser cancellation scope', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })
    const { activeBackend } = await import('./backend')
    const controller = new AbortController()
    const options = { effect: 'bloom' as const, preview: true }
    await activeBackend.process([], options, undefined, controller.signal)
    expect(mocks.scope).not.toHaveBeenCalled()
    // Native work has its own cancellation: the signal reaches it directly.
    expect(mocks.native).toHaveBeenCalledWith([], options, undefined, controller.signal)
  })

  it('keeps configured server rendering outside the browser cancellation scope', async () => {
    vi.stubEnv('VITE_MOSH_SERVER', 'https://render.example')
    const { activeBackend } = await import('./backend')
    const controller = new AbortController()
    const options = { effect: 'bloom' as const, preview: true }
    await activeBackend.process([], options, undefined, controller.signal)
    expect(mocks.scope).not.toHaveBeenCalled()
    expect(mocks.server).toHaveBeenCalledWith([], options, undefined)
  })
})
