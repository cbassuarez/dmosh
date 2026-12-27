import { useEffect, useRef } from 'react'
import './loadingBar.css'
import { animateBloom, BLOOM_MIX } from './lineMotion'

export interface Readout {
  message: string
  busy?: boolean
  progress?: number
  cancel?: () => void
  retry?: () => void
}

function LoadingBar({ progress }: { progress?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (canvas.current) return animateBloom(canvas.current)
  }, [])
  return <span aria-hidden="true" className="load-track" data-wait={progress == null || undefined}>
    <span className="line-fill" style={progress == null ? undefined : { width: `${progress * 100}%` }}>
      <canvas ref={canvas} width={96} height={16} style={{ opacity: .28 + .72 * BLOOM_MIX }} />
    </span>
  </span>
}

export function ActivityReadout({ value }: { value?: Readout }) {
  const ratio = value?.progress
  const progress = ratio != null && ratio > 0 && ratio < 1 ? ratio : undefined
  const percent = progress == null ? undefined : Math.min(99, Math.round(progress * 100))
  return <div className={value ? 'clip-activity flex min-w-0 items-center gap-2 font-mono text-[11px] text-neutral-300' : 'sr-only'}>
    <span role="status" aria-label="Editor activity" className="min-w-0">{value?.message}</span>
    {value?.busy && <span role="progressbar" aria-label="Processing progress" aria-valuenow={percent} className="clip-progress">
      <LoadingBar key={value.message} progress={progress} />
      {percent != null && <span className="tabular-nums">{percent}%</span>}
    </span>}
    {value?.cancel && <button type="button" className="min-h-8 px-2 text-neutral-200 underline" onClick={value.cancel}>Cancel</button>}
    {value?.retry && <button type="button" className="min-h-8 px-2 text-neutral-200 underline" onClick={value.retry}>Retry</button>}
  </div>
}
