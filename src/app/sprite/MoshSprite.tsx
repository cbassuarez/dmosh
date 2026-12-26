// Empty-preview mascot. See docs/empty-state-sprite.md.
import { useEffect, useRef, useState } from 'react'
import { MoshSprite as Engine, type RigName } from './engine'
import { chooseRig, type FormFactor } from './hardware'

const isDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
// Desktop app: the OS knows (`form_factor` command). Web: weighted evidence.
const native = isDesktop ? async () => (await import('@tauri-apps/api/core')).invoke<FormFactor>('form_factor') : undefined

export function MoshSprite({ rig: forced }: { rig?: RigName }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [rig, setRig] = useState<RigName | null>(forced ?? null)
  useEffect(() => {
    if (forced) { setRig(forced); return }
    let live = true
    chooseRig(native).then((c) => { if (live) setRig(c.rig) })
    return () => { live = false }
  }, [forced])
  useEffect(() => {
    if (!rig) return
    const engine = new Engine(ref.current!, {
      rig,
      seed: (Math.random() * 2 ** 32) >>> 0,
      reducedMotion: typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
      // the Source drop zone (DropRow) — the sprite looks at it when a file is dragged in
      dropTarget: () => document.querySelector('input[aria-label="Browse video"]')?.closest('div')?.getBoundingClientRect() ?? null,
    })
    return () => engine.destroy()
  }, [rig])
  return (
    <div className="dmosh-sprite" data-rig={rig ?? undefined} aria-hidden>
      <canvas ref={ref} style={{ width: 84, height: 84, display: 'block', visibility: rig ? 'visible' : 'hidden' }} />
    </div>
  )
}
