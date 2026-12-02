import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'

export default function StartModal({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.showModal()
    headingRef.current?.focus()
    return () => dialog.close()
  }, [])

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="start-title"
      aria-describedby="start-description"
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return
        const targets = event.currentTarget.querySelectorAll<HTMLElement>('button, a[href]')
        const first = targets[0]
        const last = targets[targets.length - 1]
        if (event.shiftKey && (document.activeElement === first || document.activeElement === headingRef.current)) {
          event.preventDefault()
          last?.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first?.focus()
        }
      }}
      className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto border border-neutral-300 bg-white p-6 text-neutral-800 backdrop:bg-black/40 sm:p-8"
    >
      <div className="flex items-start justify-between gap-4">
        <h2 ref={headingRef} id="start-title" tabIndex={-1} className="font-mono text-lg font-medium outline-none">
          Start with a short clip
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close getting started"
          className="-mr-2 -mt-2 flex h-10 w-10 shrink-0 items-center justify-center text-neutral-500 hover:text-neutral-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-700"
        >
          <X size={18} aria-hidden />
        </button>
      </div>
      <p id="start-description" className="mt-3 text-base leading-relaxed">
        dmosh creates melting glitches and transitions from your videos.
      </p>
      <ol className="mt-5 list-decimal space-y-2 pl-5 text-sm leading-relaxed">
        <li>Add a video in Source. Set In and Out to choose a section.</li>
        <li>Choose an effect. Try P-frame duplication first.</li>
        <li>Press Mosh. Keep a take while trying another, then compare.</li>
        <li>Download your preferred take to use in an editor.</li>
      </ol>
      <p className="mt-5 text-sm text-neutral-500">Processing happens on your device.</p>
      <div className="mt-6 flex items-center justify-between gap-4">
        <a href="/about/" className="text-sm underline underline-offset-4 hover:text-neutral-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-700">
          How it works
        </a>
        <button type="button" onClick={onClose} className="min-h-11 border border-neutral-800 bg-neutral-800 px-5 py-2.5 font-mono text-sm font-medium text-white hover:bg-neutral-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-700">
          Start
        </button>
      </div>
    </dialog>
  )
}
