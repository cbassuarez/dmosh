export type UpdatePhase = 'idle' | 'checking' | 'downloading' | 'ready' | 'installing' | 'installed' | 'current' | 'error' | 'disabled'

export interface UpdateState {
  phase: UpdatePhase
  enabled: boolean
  visible: boolean
  version?: string
  notes?: string
  downloaded: number
  total?: number
  message?: string
}

export interface DownloadProgress {
  event: 'Started' | 'Progress' | 'Finished'
  data?: { contentLength?: number; chunkLength?: number }
}

export interface PendingUpdate {
  version: string
  body?: string
  download(onProgress: (event: DownloadProgress) => void): Promise<void>
  install(): Promise<void>
  close(): Promise<void>
}

export interface UpdateDependencies {
  enabled(): Promise<boolean>
  check(): Promise<PendingUpdate | null>
  relaunch(): Promise<void>
}

// One operation owns the native update resource at a time. In particular, a
// deferred update stays downloaded until the user chooses a safe install time.
export class DesktopUpdates {
  state: UpdateState = { phase: 'idle', enabled: false, visible: false, downloaded: 0 }
  private active = true
  private operation = false
  private pending: PendingUpdate | null = null
  private deferred = false
  private manualRequested = false
  private listeners = new Set<(state: UpdateState) => void>()

  constructor(private dependencies: UpdateDependencies) {}

  subscribe(listener: (state: UpdateState) => void): () => void {
    this.listeners.add(listener)
    listener(this.state)
    return () => this.listeners.delete(listener)
  }

  private set(patch: Partial<UpdateState>) {
    if (!this.active) return
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((listener) => listener(this.state))
  }

  isInstalling = () => this.state.phase === 'installing' || this.state.phase === 'installed'

  dismiss = () => {
    if (!this.isInstalling()) {
      this.deferred = true
      this.manualRequested = false
      this.set({ visible: false })
    }
  }

  async check(manual = false): Promise<void> {
    if (!this.active) return
    if (manual) {
      this.deferred = false
      this.manualRequested = true
    }
    if (this.operation) {
      if (manual) this.set({ visible: true })
      return
    }
    if (this.pending || this.isInstalling()) {
      if (manual) this.set({ visible: true })
      return
    }
    this.manualRequested = manual
    this.operation = true
    let update: PendingUpdate | null = null
    let stage: 'check' | 'download' = 'check'
    this.set({ phase: 'checking', visible: manual, message: undefined, downloaded: 0, total: undefined })
    try {
      const enabled = await this.dependencies.enabled()
      if (!this.active) return
      this.set({ enabled })
      if (!enabled) {
        this.set({ phase: 'disabled', visible: this.manualRequested, message: 'This build uses manual updates. Download the latest release from GitHub.' })
        return
      }
      update = await this.dependencies.check()
      if (!this.active) return
      if (!update) {
        this.set({ phase: 'current', visible: this.manualRequested, version: undefined, notes: undefined, message: 'You’re running the latest version.' })
        return
      }
      stage = 'download'
      this.set({ phase: 'downloading', visible: true, version: update.version, notes: update.body })
      await update.download((event) => {
        if (event.event === 'Started') {
          const length = event.data?.contentLength
          this.set({ downloaded: 0, total: length && length > 0 ? length : undefined })
        } else if (event.event === 'Progress') {
          const chunk = event.data?.chunkLength ?? 0
          if (Number.isFinite(chunk) && chunk > 0) this.set({ downloaded: this.state.downloaded + chunk })
        }
      })
      if (!this.active) return
      this.pending = update
      update = null // ownership passes to install() or dispose()
      this.set({ phase: 'ready', visible: !this.deferred, message: undefined })
    } catch {
      this.set({
        phase: 'error', visible: stage === 'download' || this.manualRequested,
        message: stage === 'download'
          ? 'Could not download or verify the update. Your current version is still installed. Try again.'
          : 'Could not check for updates. Check your connection and try again.',
      })
    } finally {
      if (update) await this.close(update)
      this.operation = false
    }
  }

  async install(blockReason: () => string | null): Promise<void> {
    if (!this.active || this.operation || !this.pending || blockReason()) return
    this.operation = true // locks synchronously, before any native import/await
    const update = this.pending
    this.pending = null
    this.set({ phase: 'installing', visible: true, message: undefined })
    let installed = false
    try {
      await update.install()
      installed = true
      this.set({ phase: 'installed', visible: true, message: 'Update installed. Restart dmosh to finish.' })
      if (this.active) await this.dependencies.relaunch()
    } catch {
      this.set(installed
        ? { phase: 'installed', visible: true, message: 'Update installed. Quit and reopen dmosh to finish.' }
        : { phase: 'error', visible: true, message: 'Could not install the update. Try again, or download the latest release.' })
    } finally {
      await this.close(update)
      this.operation = false
    }
  }

  private async close(update: PendingUpdate) {
    try { await update.close() } catch { /* Closing an already-consumed native resource is harmless. */ }
  }

  dispose() {
    this.active = false
    this.listeners.clear()
    if (this.pending) void this.close(this.pending)
    this.pending = null
    // An in-flight download owns its resource and closes it in check()'s finally.
  }
}
