import { useEffect, useMemo, useRef, useState } from 'react'
import type { MoshEffect, MoshOptions, Range } from '../mosh/datamosh'
import { processMoshQueued } from '../mosh/processQueue'
import { getComparisonNote, getRenderReference } from '../mosh/renderArtifacts'
import type { EffectMask, FrameInterval } from '../mosh/selection'
import PreviewComparison, { type PreviewPair } from './PreviewComparison'

const PREVIEW_MAX_DIMENSION = 360
const PREVIEW_DEBOUNCE_MS = 450

interface Props {
  clipA: File
  clipB?: File | null
  sourceUrl: string
  effect: MoshEffect
  intensity: number
  compression?: number
  motionBlackBackground?: boolean
  range?: Range
  frameRange?: FrameInterval
  trimToFrameRange?: boolean
  sectionStart?: number
  mask?: EffectMask
  trim?: { start: number; end: number }
  enabled?: boolean
  active?: boolean
  aspectRatio?: number
  seekTime?: number
  repeat: number
  dropI: boolean
  dropP: boolean
  seed: number
}

interface PreviewJob {
  key: string
  inputs: File[]
  options: MoshOptions
  sourceStart?: number
}

interface PreviewState {
  status: 'idle' | 'working' | 'done' | 'error'
  progress: number
  phase: string
  error: string | null
}

const fileIds = new WeakMap<File, number>()
const maskIds = new WeakMap<EffectMask, number>()
let nextFileId = 0
let nextMaskId = 0
function fileKey(file: File | null | undefined): number | null {
  if (!file) return null
  if (!fileIds.has(file)) fileIds.set(file, ++nextFileId)
  return fileIds.get(file)!
}

function maskKey(mask: EffectMask | undefined) {
  if (!mask) return undefined
  if (!maskIds.has(mask)) maskIds.set(mask, ++nextMaskId)
  // Mask edits replace the immutable object; never serialize tracked pixels.
  return { identity: maskIds.get(mask)!, invert: Boolean(mask.invert) }
}

export default function EffectPreview({
  clipA,
  clipB,
  sourceUrl,
  effect,
  intensity,
  compression,
  motionBlackBackground,
  range,
  frameRange,
  trimToFrameRange,
  sectionStart,
  mask,
  trim,
  enabled = true,
  active = true,
  aspectRatio,
  seekTime,
  repeat,
  dropI,
  dropP,
  seed,
}: Props) {
  const [preview, setPreview] = useState<PreviewState>({
    status: 'idle', progress: 0, phase: '', error: null,
  })
  const [retry, setRetry] = useState(0)
  const [completed, setCompleted] = useState<PreviewPair | null>(null)
  const [pending, setPending] = useState<PreviewPair | null>(null)
  const completedRef = useRef<PreviewPair | null>(null)
  const pendingRef = useRef<PreviewPair | null>(null)
  const ownedUrls = useRef(new Set<string>())
  const failedRef = useRef<{ key: string; retry: number; error: string } | null>(null)
  const shouldRun = enabled && active
  const currentAspectRatio = useRef(aspectRatio)
  currentAspectRatio.current = aspectRatio

  const job = useMemo<PreviewJob | null>(() => {
    if (effect === 'transition' && !clipB) return null
    const options: MoshOptions = {
      effect, intensity, compression, motionBlackBackground, seed, maxDimension: PREVIEW_MAX_DIMENSION,
      keepAudio: false, preview: true,
      range: effect === 'transition' || !range ? undefined : { ...range },
      frameRange: effect === 'transition' || !frameRange ? undefined : { ...frameRange },
      trimToFrameRange: effect === 'transition' ? undefined : trimToFrameRange,
      mask,
      trim: effect === 'transition' || !trim ? undefined : { ...trim },
      dropI, dropP, repeat,
    }
    return {
      key: JSON.stringify({ a: fileKey(clipA), b: fileKey(clipB), ...options, mask: maskKey(options.mask) }),
      inputs: effect === 'transition' ? [clipA, clipB!] : [clipA],
      options,
      sourceStart: sectionStart ?? options.trim?.start,
    }
  }, [clipA, clipB, compression, motionBlackBackground, dropI, dropP, effect, intensity, range, frameRange, trimToFrameRange, sectionStart, mask, repeat, seed, trim])
  const currentJob = useRef(job)
  currentJob.current = job

  useEffect(() => () => {
    for (const url of ownedUrls.current) URL.revokeObjectURL(url)
    ownedUrls.current.clear()
  }, [])

  // Revoke only after React has detached the previous pair's media elements.
  useEffect(() => {
    const live = new Set([completed?.referenceUrl, completed?.resultUrl, pending?.referenceUrl, pending?.resultUrl])
    for (const url of ownedUrls.current) {
      if (!live.has(url)) { URL.revokeObjectURL(url); ownedUrls.current.delete(url) }
    }
  }, [completed, pending])

  useEffect(() => {
    pendingRef.current = null
    setPending(null)
    if (!shouldRun) {
      setPreview((current) => current.status === 'working'
        ? { ...current, status: 'idle', progress: 0, phase: '' }
        : current)
      return
    }
    if (!job) {
      setPreview({ status: 'idle', progress: 0, phase: '', error: null })
      return
    }
    if (completedRef.current?.key === job.key && failedRef.current?.key !== job.key) {
      setPreview({ status: 'done', progress: 1, phase: '', error: null })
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
        const reference = getRenderReference(blob)
        const comparisonNote = getComparisonNote(blob) ?? (!reference && job.options.effect === 'transition' ? 'Original comparison unavailable for this transition.' : undefined)
        const resultUrl = URL.createObjectURL(blob)
        const referenceUrl = comparisonNote ? '' : URL.createObjectURL(reference ?? job.inputs[0])
        ownedUrls.current.add(resultUrl)
        if (referenceUrl) ownedUrls.current.add(referenceUrl)
        const candidate: PreviewPair = {
          key: job.key, resultUrl, referenceUrl, matchedReference: Boolean(reference),
          referenceTrim: !reference && job.options.trim ? { ...job.options.trim } : undefined,
          aspectRatio: currentAspectRatio.current,
          sourceStart: job.sourceStart ?? 0,
          comparisonNote,
        }
        pendingRef.current = candidate
        setPending(candidate)
        setPreview({ status: 'working', progress: 1, phase: 'loading preview', error: null })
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
  }, [job, shouldRun, retry])

  const accept = (key: string) => {
    const candidate = pendingRef.current
    if (!candidate || candidate.key !== key || currentJob.current?.key !== key) return
    completedRef.current = candidate
    pendingRef.current = null
    failedRef.current = null
    setCompleted(candidate)
    setPending(null)
    setPreview({ status: 'done', progress: 1, phase: '', error: null })
  }
  const failMedia = (key: string, message: string) => {
    const candidateFailed = pendingRef.current?.key === key
    if (!candidateFailed && (completedRef.current?.key !== key || currentJob.current?.key !== key)) return
    failedRef.current = { key, retry, error: message }
    if (candidateFailed) { pendingRef.current = null; setPending(null) }
    setPreview({ status: 'error', progress: 0, phase: '', error: message })
  }
  const sourcePair: PreviewPair = { key: `source:${fileKey(clipA)}`, referenceUrl: sourceUrl, referenceTrim: trim, sourceStart: trim?.start ?? 0, aspectRatio, referenceLabel: effect === 'transition' ? 'Original A' : undefined }
  const shown = completed ?? sourcePair
  const updating = shouldRun && preview.status === 'working'
  const failure = shouldRun && preview.status === 'error'
  const note = !job && shouldRun ? `Load clip B for preview.${completed ? ' Showing previous result.' : ''}`
    : updating ? `${completed ? 'Updating preview · showing previous result' : 'Preparing preview'} · ${preview.phase} ${Math.round(preview.progress * 100)}%`
    : completed?.comparisonNote ? completed.comparisonNote
    : completed && !completed.matchedReference ? 'Equal elapsed time. Original holds its last frame.' : ''
  return (
    <div className="effect-preview">
      <PreviewComparison pair={shown} pendingPair={pending} active={active}
        seekTime={seekTime === undefined ? undefined : Math.max(0, seekTime - (shown.sourceStart ?? shown.referenceTrim?.start ?? 0))}
        onReady={accept} onError={failMedia} />
      <div className="effect-preview-status">
        <span title={failure ? preview.error ?? undefined : undefined} role={failure ? 'alert' : updating || (!job && shouldRun) ? 'status' : undefined}>{failure ? `${preview.error}${completed ? ' · showing previous result' : ''}` : note}</span>
        {failure && <button type="button" onClick={() => setRetry((value) => value + 1)}>Retry preview</button>}
      </div>
    </div>
  )
}
