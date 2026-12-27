import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FrameTimeline } from '../mosh/frameTimeline'
import ImportDialog from './ImportDialog'

export type Slot = 'A' | 'B'
type Target = Slot | 'either'
interface Editor {
  A: File | null
  B: File | null
  transition: boolean
  modal: boolean
  busy: () => boolean
  commit: (slot: Slot, file: File, timeline?: FrameTimeline) => void
}
export interface Candidate {
  file: File
  target: Target
  approvedSlot?: Slot
  editor: Editor
}

const extensions = 'mp4,mov,m4v,webm,avi,mkv,mpg,mpeg,mts,m2ts,3gp'.split(',')
export const videoAccept = ['video/*', ...extensions.map(ext => '.' + ext)].join(',')

function videoError(file: File) {
  if (!file.size) return 'Choose a video that isn’t empty.'
  const ext = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()
  if (!file.type.startsWith('video/') && (!extensions.includes(ext) || /^(image|audio|text)\//.test(file.type))) {
    return 'Choose a video file, such as MP4, MOV or WebM.'
  }
}

function dropTarget(editor: Editor, element: EventTarget | null): Target {
  const row = element instanceof Element ? element.closest<HTMLElement>('[data-clip-slot]')?.dataset.clipSlot : null
  if (row === 'A' || (row === 'B' && editor.transition)) return row
  return editor.transition && editor.A ? 'either' : 'A'
}

// A drop and a file selection are the same request. Only replacing an existing
// source needs confirmation and a way to roll back if the new file fails.
export function useClipImport(editor: Editor) {
  const latest = useRef(editor)
  const active = useRef<Candidate | null>(null)
  const committing = useRef(false)
  const [candidate, setCandidate] = useState<Candidate | null>(null)
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const cancel = useCallback(() => {
    active.current = null
    setCandidate(null)
  }, [])

  useLayoutEffect(() => {
    latest.current = editor
    committing.current = false
    const before = active.current?.editor
    if (before && (editor.A !== before.A || editor.B !== before.B || editor.transition !== before.transition ||
        editor.modal || editor.busy())) cancel()
  })

  const commit = useCallback((slot: Slot, file: File, timeline?: FrameTimeline) => {
    // Native window events can arrive twice before React paints the new slot.
    committing.current = true
    latest.current.commit(slot, file, timeline)
  }, [])

  const blocked = useCallback(() => committing.current || !!active.current || latest.current.modal || latest.current.busy(), [])
  const request = useCallback((target: Target, file: File) => {
    const state = latest.current
    if (blocked()) return
    const problem = videoError(file)
    if (problem) { setError(problem); return }
    setError('')
    if (target !== 'either' && !state[target]) return commit(target, file)
    const next = { target, file, editor: state }
    active.current = next
    setCandidate(next)
  }, [blocked, commit])

  const finishReplacement = useCallback((pending: Candidate, result: { timeline?: FrameTimeline } | null) => {
    if (active.current !== pending || !pending.approvedSlot) return
    cancel()
    if (!result) setError('Couldn’t read this video. Try another clip.')
    else if (!latest.current.busy()) commit(pending.approvedSlot, pending.file, result.timeline)
  }, [cancel, commit])

  useEffect(() => {
    let depth = 0
    const clear = () => { depth = 0; setFeedback('') }
    const fileTransfer = (event: DragEvent) => {
      const data = event.dataTransfer
      if (!data) return
      const types = Array.from(data.types || [])
      if (types.includes('Files') || data.files?.length || Array.from(data.items || []).some(item => item.kind === 'file')) {
        event.preventDefault()
        return data
      }
      // Never navigate away from an edit when a link is dragged in as a video.
      if (types.includes('text/uri-list')) {
        event.preventDefault()
        data.dropEffect = 'none'
      }
    }
    const hover = (event: DragEvent) => {
      const data = fileTransfer(event)
      if (!data) return
      if (event.type === 'dragenter') depth++
      if (blocked()) { data.dropEffect = 'none'; clear(); return }
      data.dropEffect = 'copy'
      const state = latest.current
      const slot = dropTarget(state, event.target)
      setFeedback(slot === 'either' ? 'Choose clip A or B' : state[slot]
        ? 'Drop to review replacement' : state.transition ? 'Add clip ' + slot : 'Drop a video')
    }
    const leave = () => { if (--depth <= 0) clear() }
    const drop = (event: DragEvent) => {
      clear()
      // Also consume drops over file inputs, popovers and busy controls: no
      // browser navigation or second native change event for the same file.
      const data = fileTransfer(event)
      if (!data || blocked()) return
      const items = Array.from(data.items || []).filter(item => item.kind === 'file')
      let directory = false
      try { directory = !!items[0]?.webkitGetAsEntry?.()?.isDirectory } catch {
        setError('Couldn’t open this file. Try choosing it in Source.')
        return
      }
      if (data.files?.length !== 1 || items.length > 1 || directory) {
        setError('Drop one video file at a time.')
        return
      }
      request(dropTarget(latest.current, event.target), data.files[0])
    }
    window.addEventListener('dragenter', hover, true)
    window.addEventListener('dragover', hover, true)
    window.addEventListener('dragleave', leave, true)
    window.addEventListener('drop', drop, true)
    window.addEventListener('dragend', clear)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('dragenter', hover, true)
      window.removeEventListener('dragover', hover, true)
      window.removeEventListener('dragleave', leave, true)
      window.removeEventListener('drop', drop, true)
      window.removeEventListener('dragend', clear)
      window.removeEventListener('blur', clear)
    }
  }, [blocked, request])

  return {
    active: !!candidate,
    replacement: candidate?.approvedSlot ? candidate : null,
    finishReplacement,
    cancel,
    pick: request,
    ui: <>
      {feedback && !candidate && <div className="pointer-events-none fixed inset-0 z-40 border-2" style={{ borderColor: 'var(--accent)' }}>
        <span className="absolute left-1/2 top-4 -translate-x-1/2 whitespace-nowrap bg-neutral-900 px-4 py-3 font-mono text-xs text-white shadow-lg">{feedback}</span>
      </div>}
      {error && !feedback && !candidate && <div role="alert" className="fixed left-1/2 top-4 z-40 flex w-max max-w-[95vw] -translate-x-1/2 items-center gap-4 bg-neutral-900 px-4 py-2 text-sm text-white shadow-lg">
        {error}<button type="button" className="min-h-9 underline" onClick={() => setError('')}>Dismiss</button>
      </div>}
      {candidate && !candidate.approvedSlot && <ImportDialog candidate={candidate} cancel={cancel} replace={slot => {
        if (active.current !== candidate) return
        if (!latest.current[slot]) {
          cancel()
          return commit(slot, candidate.file)
        }
        const next = { ...candidate, approvedSlot: slot }
        active.current = next
        setCandidate(next)
      }} />}
    </>,
  }
}
