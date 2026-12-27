import { useLayoutEffect, useRef } from 'react'
import type { Candidate, Slot } from './useClipImport'

export default function ImportDialog({ candidate, cancel, replace }: {
  candidate: Candidate
  cancel: () => void
  replace: (slot: Slot) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  const { file, target, editor } = candidate
  const slots: Slot[] = target === 'either' ? (editor.B ? ['A', 'B'] : ['B', 'A']) : [target]
  const title = target === 'either'
    ? (editor.B ? 'Which clip should this replace?' : 'Add clip B or replace A?')
    : editor.transition ? 'Replace clip ' + target + '?' : 'Replace the current clip?'
  return <dialog ref={ref} aria-labelledby="import-title" aria-describedby="import-detail"
    role="alertdialog" onCancel={event => { event.preventDefault(); cancel() }}
    className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto border border-neutral-300 bg-white p-6 text-neutral-800 backdrop:bg-black/50">
    <h2 id="import-title" className="font-mono text-base font-medium">{title}</h2>
    <div id="import-detail" className="mt-3 break-words text-sm leading-relaxed">
      {target === 'either'
        ? <>
          <p>New video · <bdi>{file.name}</bdi></p>
          <p>A · <bdi>{editor.A?.name}</bdi></p>
          {editor.B && <p>B · <bdi>{editor.B.name}</bdi></p>}
        </>
        : <p><bdi>{file.name}</bdi> will replace <bdi>{editor[target]?.name}</bdi>.</p>}
      <p className="mt-2">{target === 'B' ? 'Clip A will stay in place.' :
        (editor.transition ? 'Replacing A' : 'Replacing the clip') + ' clears its section and mask.'} Rendered takes stay available.</p>
    </div>
    <div className="mt-5 flex flex-wrap justify-end gap-2">
      <button type="button" onClick={cancel} className="min-h-11 border border-neutral-400 px-4 text-sm">Cancel</button>
      {slots.map(slot => <button type="button" key={slot} onClick={() => replace(slot)}
        className="min-h-11 bg-neutral-900 px-4 text-sm text-white">{target === 'either' ? (editor[slot] ? 'Replace ' : 'Add ') + slot : 'Replace clip'}</button>)}
    </div>
  </dialog>
}
