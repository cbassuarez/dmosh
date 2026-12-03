import { useCallback, useEffect, useRef, useState } from 'react'
import { DesktopUpdates, type UpdateState } from './desktopUpdates'

const CHECK_INTERVAL = 6 * 60 * 60 * 1000
const INITIAL: UpdateState = { phase: 'idle', enabled: false, visible: false, downloaded: 0 }

export function useDesktopUpdates(isDesktop: boolean, blockReason: () => string | null) {
  const [state, setState] = useState(INITIAL)
  const controller = useRef<DesktopUpdates | null>(null)
  const guard = useRef(blockReason)
  guard.current = blockReason

  useEffect(() => {
    if (!isDesktop) return
    const updates = new DesktopUpdates({
      enabled: async () => {
        const { invoke } = await import('@tauri-apps/api/core')
        return invoke<boolean>('updater_enabled')
      },
      check: async () => {
        const { check } = await import('@tauri-apps/plugin-updater')
        const update = await check({ timeout: 15_000 })
        return update ? {
          version: update.version,
          body: update.body,
          download: (onProgress) => update.download(onProgress, { timeout: 300_000 }),
          install: () => update.install(),
          close: () => update.close(),
        } : null
      },
      relaunch: async () => {
        const { relaunch } = await import('@tauri-apps/plugin-process')
        await relaunch()
      },
    })
    controller.current = updates
    const unsubscribe = updates.subscribe(setState)
    void updates.check()
    const interval = window.setInterval(() => void updates.check(), CHECK_INTERVAL)
    return () => {
      window.clearInterval(interval)
      unsubscribe()
      updates.dispose()
      if (controller.current === updates) controller.current = null
    }
  }, [isDesktop])

  const check = useCallback(() => { void controller.current?.check(true) }, [])
  const install = useCallback(() => { void controller.current?.install(() => guard.current()) }, [])
  const dismiss = useCallback(() => controller.current?.dismiss(), [])
  const isInstalling = useCallback(() => controller.current?.isInstalling() ?? false, [])
  return { state, check, install, dismiss, isInstalling, installing: state.phase === 'installing' || state.phase === 'installed' }
}
