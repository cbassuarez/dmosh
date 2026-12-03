import { useEffect, useMemo, useRef, useState } from 'react'
import type { MoshEffect, MoshOptions, Range } from '../mosh/datamosh'
import { processMoshQueued } from '../mosh/processQueue'

const PREVIEW_MAX_DIMENSION = 360
const PREVIEW_DEBOUNCE_MS = 450

interface Props {
  clipA: File
  clipB?: File | null
  sourceUrl: string
  effect: MoshEffect
  intensity: number
  compression?: number
  range: Range
  trim?: { start: number; end: number }
  enabled?: boolean
  repeat: number
  dropI: boolean
  dropP: boolean
  seed: number
}

interface PreviewJob {
  key: string
  inputs: File[]
  options: MoshOptions
}

interface PreviewState {
  status: 'idle' | 'working' | 'done' | 'error'
  key: string | null
  url: string | null
  progress: number
  phase: string
  error: string | null
}

const fileIds = new WeakMap<File, number>()
let nextFileId = 0
function fileKey(file: File | null | undefined): number | null {
  if (!file) return null
  if (!fileIds.has(file)) fileIds.set(file, ++nextFileId)
  return fileIds.get(file)!
}

export default function EffectPreview({
  clipA,
  clipB,
  sourceUrl,
  effect,
  intensity,
  compression,
  range,
  trim,
  enabled = true,
  repeat,
  dropI,
  dropP,
  seed,
}: Props) {
  const [preview, setPreview] = useState<PreviewState>({
    status: 'idle', key: null, url: null, progress: 0, phase: '', error: null,
  })
  const [retry, setRetry] = useState(0)
  const completedRef = useRef<{ key: string; url: string } | null>(null)
  const failedRef = useRef<{ key: string; retry: number; error: string } | null>(null)
  const sourceRef = useRef<HTMLVideoElement>(null)

  const job = useMemo<PreviewJob | null>(() => {
    if (effect === 'transition' && !clipB) return null
    const options: MoshOptions = {
      effect, intensity, compression, seed, maxDimension: PREVIEW_MAX_DIMENSION,
      keepAudio: false, preview: true,
      range: effect === 'transition' ? undefined : range,
      trim: effect === 'transition' ? undefined : trim,
      dropI, dropP, repeat,
    }
    return {
      key: JSON.stringify({ a: fileKey(clipA), b: fileKey(clipB), ...options }),
      inputs: effect === 'transition' ? [clipA, clipB!] : [clipA],
      options,
    }
  }, [clipA, clipB, compression, dropI, dropP, effect, intensity, range, repeat, seed, trim])

  useEffect(() => () => {
    if (completedRef.current) URL.revokeObjectURL(completedRef.current.url)
  }, [])

  useEffect(() => {
    if (!enabled) {
      setPreview((current) => current.status === 'working'
        ? { ...current, status: 'idle', progress: 0, phase: '' }
        : current)
      return
    }
    if (!job) {
      if (completedRef.current) URL.revokeObjectURL(completedRef.current.url)
      completedRef.current = null
      setPreview({ status: 'idle', key: null, url: null, progress: 0, phase: '', error: null })
      return
    }
    if (completedRef.current?.key === job.key) {
      setPreview({ status: 'done', ...completedRef.current, progress: 1, phase: '', error: null })
      return
    }
    if (failedRef.current?.key === job.key && failedRef.current.retry === retry) {
      const error = failedRef.current.error
      setPreview((current) => ({ ...current, status: 'error', progress: 0, phase: '', error }))
      return
    }

    const controller = new AbortController()
    setPreview((current) => ({ ...current, status: 'working', progress: 0, phase: 'waiting', error: null }))
    const timer = window.setTimeout(() => {
      setPreview((current) => ({ ...current, phase: 'queued' }))
      void processMoshQueued(job.inputs, job.options, (progress, phase) => {
        if (!controller.signal.aborted) {
          setPreview((current) => ({ ...current, progress, phase: phase.toLowerCase() }))
        }
      }, controller.signal).then((blob) => {
        if (controller.signal.aborted) return
        const url = URL.createObjectURL(blob)
        if (completedRef.current) URL.revokeObjectURL(completedRef.current.url)
        completedRef.current = { key: job.key, url }
        failedRef.current = null
        setPreview({ status: 'done', key: job.key, url, progress: 1, phase: '', error: null })
      }).catch((error: unknown) => {
        if (controller.signal.aborted) return
        const message = error instanceof Error ? error.message : 'Preview render failed'
        failedRef.current = { key: job.key, retry, error: message }
        setPreview((current) => ({
          ...current, status: 'error', progress: 0, phase: '',
          error: message,
        }))
      })
    }, PREVIEW_DEBOUNCE_MS)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [job, enabled, retry])

  const hasCurrentPreview = Boolean(job && preview.key === job.key && preview.url)
  const keepSourceInSection = () => {
    const video = sourceRef.current
    if (!video || !trim || effect === 'transition') return
    if (video.currentTime < trim.start || video.currentTime >= trim.end) video.currentTime = trim.start
  }

  return (
    <div className="relative flex h-full w-full items-center justify-center">
      {hasCurrentPreview ? (
        <video key={preview.url!} src={preview.url!} className="max-h-full max-w-full object-contain" autoPlay loop muted playsInline />
      ) : (
        <video ref={sourceRef} key={sourceUrl} src={sourceUrl} className="max-h-full max-w-full object-contain" autoPlay loop muted playsInline onLoadedMetadata={keepSourceInSection} onTimeUpdate={keepSourceInSection} />
      )}

      {enabled && !job && effect === 'transition' && (
        <span className="absolute left-0 top-0 bg-black/70 px-2 py-1 font-mono text-[11px] text-white/70">load clip B for preview</span>
      )}
      {enabled && preview.status === 'working' && (
        <span role="status" className="absolute left-0 top-0 bg-black/70 px-2 py-1 font-mono text-[11px] text-white/70">
          {preview.phase || 'working'} {Math.round(preview.progress * 100)}%
        </span>
      )}
      {enabled && preview.status === 'error' && (
        <div className="absolute bottom-0 left-0 right-0 flex items-center justify-between gap-3 bg-black/80 px-3 py-2 text-[12px] text-white/80">
          <span role="alert">{preview.error}</span>
          <button type="button" onClick={() => setRetry((value) => value + 1)} className="shrink-0 border border-neutral-600 px-2 py-1 hover:border-neutral-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white">Retry preview</button>
        </div>
      )}
    </div>
  )
}
