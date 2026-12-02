import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ process: vi.fn() }))
vi.mock('./backend', () => ({ activeBackend: { process: mocks.process } }))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const options = { effect: 'bloom' as const }
const blob = new Blob(['finished'])

beforeEach(() => { vi.resetModules(); mocks.process.mockReset() })

describe('shared render queue', () => {
  it('does not run another backend until the active render settles', async () => {
    const first = deferred<Blob>()
    mocks.process.mockReturnValueOnce(first.promise).mockResolvedValueOnce(blob)
    const { processMoshQueued } = await import('./processQueue')
    const a = processMoshQueued([], options)
    const b = processMoshQueued([], { effect: 'shuffle' })
    expect(mocks.process).toHaveBeenCalledTimes(1)
    first.resolve(blob)
    await expect(a).resolves.toBe(blob)
    await expect(b).resolves.toBe(blob)
    expect(mocks.process).toHaveBeenCalledTimes(2)
  })

  it('removes an obsolete queued preview without ever sending it to the backend', async () => {
    const first = deferred<Blob>()
    mocks.process.mockReturnValueOnce(first.promise).mockResolvedValueOnce(blob)
    const { processMoshQueued } = await import('./processQueue')
    const active = processMoshQueued([], options)
    const controller = new AbortController()
    const stale = processMoshQueued([], { effect: 'shuffle', intensity: 0.2 }, undefined, controller.signal)
    const rejected = expect(stale).rejects.toMatchObject({ name: 'AbortError' })
    const latest = processMoshQueued([], { effect: 'shuffle', intensity: 0.8 })
    controller.abort()
    await rejected
    first.resolve(blob)
    await active
    await latest
    expect(mocks.process.mock.calls.map((call) => call[1].intensity)).toEqual([undefined, 0.8])
  })

  it('discards an aborted active result but holds the worker lock until completion', async () => {
    const first = deferred<Blob>()
    let report!: (ratio: number, phase: string) => void
    mocks.process.mockImplementationOnce((_inputs, _options, progress) => { report = progress; return first.promise }).mockResolvedValueOnce(blob)
    const { processMoshQueued } = await import('./processQueue')
    const controller = new AbortController()
    const progress = vi.fn()
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener')
    const active = processMoshQueued([], options, progress, controller.signal)
    const rejected = expect(active).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    await rejected
    const next = processMoshQueued([], { effect: 'shuffle' })
    report(0.5, 'old progress')
    expect(progress).not.toHaveBeenCalled()
    expect(mocks.process).toHaveBeenCalledTimes(1)
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function))
    first.resolve(blob)
    await next
    expect(mocks.process).toHaveBeenCalledTimes(2)
  })

  it('releases the queue after a failed render and rejects already-aborted jobs', async () => {
    mocks.process.mockRejectedValueOnce(new Error('bad input')).mockResolvedValueOnce(blob)
    const { processMoshQueued } = await import('./processQueue')
    const failed = processMoshQueued([], options)
    const rejected = expect(failed).rejects.toThrow('bad input')
    const controller = new AbortController()
    controller.abort()
    await expect(processMoshQueued([], options, undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    const next = processMoshQueued([], { effect: 'shuffle' })
    await rejected
    await expect(next).resolves.toBe(blob)
    expect(mocks.process).toHaveBeenCalledTimes(2)
  })
})
