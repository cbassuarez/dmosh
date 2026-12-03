import type { UpdateState } from './desktopUpdates'

interface Props {
  state: UpdateState
  blockReason: string | null
  onCheck: () => void
  onInstall: () => void
  onDismiss: () => void
}

export default function UpdateNotice({ state, blockReason, onCheck, onInstall, onDismiss }: Props) {
  if (!state.visible) return null
  const percentage = state.total ? Math.min(100, Math.floor(state.downloaded / state.total * 100)) : undefined
  const locked = state.phase === 'installing' || state.phase === 'installed'
  return (
    <div className="shrink-0 border-b border-neutral-200 bg-white px-4 py-3 text-[12px] text-neutral-700" aria-label="Desktop updates">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1" role="status" aria-live="polite" aria-atomic="true">
          {state.phase === 'checking' && 'Checking for updates…'}
          {state.phase === 'downloading' && `Downloading and verifying dmosh ${state.version}${percentage == null ? '…' : ` · ${percentage}%`}`}
          {state.phase === 'ready' && <><strong className="font-medium">dmosh {state.version} is ready.</strong> {blockReason ?? 'Install when you’re ready to restart.'}</>}
          {state.phase === 'installing' && 'Installing update. dmosh will restart…'}
          {['installed', 'current', 'error', 'disabled'].includes(state.phase) && state.message}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {state.phase === 'ready' && (
            <button type="button" onClick={onInstall} disabled={Boolean(blockReason)} title={blockReason ?? undefined} style={!blockReason ? { background: 'var(--accent)' } : undefined} className="rounded px-3 py-1.5 font-medium text-white hover:opacity-90 disabled:bg-neutral-200 disabled:text-neutral-500">
              Install and restart
            </button>
          )}
          {state.phase === 'error' && <button type="button" onClick={onCheck} className="font-medium underline underline-offset-2">Try again</button>}
          {!locked && <button type="button" onClick={onDismiss} className="text-neutral-500 hover:text-neutral-800">{state.phase === 'ready' || state.phase === 'downloading' ? 'Later' : 'Dismiss'}</button>}
        </div>
      </div>
      {state.phase === 'downloading' && <progress aria-label="Update download" value={percentage} max={100} className="mt-2 h-1 w-full" />}
      {state.phase === 'ready' && state.notes && <details className="mt-2 max-w-3xl text-neutral-500"><summary className="cursor-pointer">Release notes</summary><p className="mt-2 max-h-36 overflow-y-auto whitespace-pre-wrap">{state.notes}</p></details>}
    </div>
  )
}
