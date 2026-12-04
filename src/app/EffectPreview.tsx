import { useEffect, useMemo, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import type { MoshEffect, MoshOptions, Range } from '../mosh/datamosh'
import { processMoshQueued } from '../mosh/processQueue'
import { getComparisonNote, getRenderReference } from '../mosh/renderArtifacts'
import type { EffectMask, FrameInterval } from '../mosh/selection'
import { renderKey } from './renderKey'
import PreviewComparison, { type PreviewPair } from './PreviewComparison'
import { PREVIEW_MAX_DIMENSION } from '../mosh/mediaPreparation'

const EDIT_DEBOUNCE_MS = 120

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
  comparisonEnabled?: boolean
  preparingSource?: boolean
  allowOpeningSample?: boolean
  onLifecycleChange?: (lifecycle: PreviewLifecycle) => void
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

export interface PreviewLifecycle {
  status: 'idle' | 'working' | 'done' | 'error'
  progress: number
  phase: string
  error: string | null
}

interface PreviewState extends PreviewLifecycle {
  jobKey?: string
  retry?: number
}

const IDLE: PreviewState = { status: 'idle', progress: 0, phase: '', error: null }
const PREPARING: PreviewLifecycle = { status: 'working', progress: 0, phase: 'preparing preview', error: null }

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
  comparisonEnabled = true,
  preparingSource = false,
  allowOpeningSample = false,
  onLifecycleChange,
  aspectRatio,
  seekTime,
  repeat,
  dropI,
  dropP,
  seed,
}: Props) {
  const [preview, setPreview] = useState(IDLE)
  const [retry, setRetry] = useState(0)
  const [completed, setCompleted] = useState<PreviewPair | null>(null)
  const [pending, setPending] = useState<PreviewPair | null>(null)
  const completedRef = useRef<PreviewPair | null>(null)
  const pendingRef = useRef<PreviewPair | null>(null)
  const ownedUrls = useRef(new Set<string>())
  const failedRef = useRef<{ key: string; retry: number; error: string } | null>(null)
  // These effects depend only on frames already seen. Sorting, shuffling,
  // reversing and choosing a peak need the entire clip to show a useful result.
  const openingSample = allowOpeningSample && preparingSource && !range && !frameRange && !mask && !trim
    && (effect === 'bloom' || effect === 'stutter' || effect === 'motionExtraction')
  const shouldRun = active && (enabled || openingSample)
  const sampleKey = useRef<string>()
  const lastStartedEffect = useRef<MoshEffect>()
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
      trim: openingSample ? { start: 0, end: 0.75 } : effect === 'transition' || !trim ? undefined : { ...trim },
      dropI, dropP, repeat,
    }
    const inputs = effect === 'transition' ? [clipA, clipB!] : [clipA]
    return {
      key: renderKey(inputs, options),
      inputs,
      options,
      sourceStart: sectionStart ?? options.trim?.start,
    }
  }, [clipA, clipB, compression, motionBlackBackground, dropI, dropP, effect, intensity, range, frameRange, trimToFrameRange, sectionStart, mask, repeat, seed, trim, openingSample])
  const currentJob = useRef(job)
  currentJob.current = job
  const lifecycle = !shouldRun || !job ? IDLE
    : preview.jobKey !== job.key || preview.retry !== retry || preview.status === 'idle' ? PREPARING : preview
  useEffect(() => { onLifecycleChange?.(lifecycle) }, [lifecycle, onLifecycleChange])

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
      setPreview((current) => current.status === 'working' ? IDLE : current)
      return
    }
    if (!job) {
      setPreview(IDLE)
      return
    }
    if (completedRef.current?.key === job.key && failedRef.current?.key !== job.key) {
      setPreview({ status: 'done', progress: 1, phase: '', error: null, jobKey: job.key, retry })
      return
    }
    if (failedRef.current?.key === job.key && failedRef.current.retry === retry) {
      const error = failedRef.current.error
      setPreview({ status: 'error', progress: 0, phase: '', error, jobKey: job.key, retry })
      return
    }

    const controller = new AbortController()
    setPreview({ ...PREPARING, jobKey: job.key, retry })
    const start = () => {
      lastStartedEffect.current = job.options.effect
      if (openingSample) sampleKey.current = job.key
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
        setPreview({ status: 'working', progress: 1, phase: 'loading preview', error: null, jobKey: job.key, retry })
      }).catch((error: unknown) => {
        if (controller.signal.aborted) return
        const message = error instanceof Error ? error.message : 'Preview render failed'
        failedRef.current = { key: job.key, retry, error: message }
        setPreview((current) => ({
          ...current, status: 'error', progress: 0, phase: '',
          error: message,
        }))
      })
    }
    // Claim the serial worker before full-clip inspection is queued on import.
    // Later adjustments share a brief debounce while the last image stays up.
    let timer: number | undefined
    if (openingSample) start()
    else timer = window.setTimeout(start, lastStartedEffect.current === job.options.effect ? EDIT_DEBOUNCE_MS : 0)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [job, shouldRun, retry, openingSample])

  const accept = (key: string) => {
    const candidate = pendingRef.current
    if (!shouldRun || !candidate || candidate.key !== key || currentJob.current?.key !== key) return
    completedRef.current = candidate
    pendingRef.current = null
    failedRef.current = null
    setCompleted(candidate)
    setPending(null)
    setPreview({ status: 'done', progress: 1, phase: '', error: null, jobKey: key, retry })
  }
  const failMedia = (key: string, message: string) => {
    const candidateFailed = pendingRef.current?.key === key
    if (!candidateFailed && (completedRef.current?.key !== key || currentJob.current?.key !== key)) return
    failedRef.current = { key, retry, error: message }
    if (candidateFailed) { pendingRef.current = null; setPending(null) }
    setPreview({ status: 'error', progress: 0, phase: '', error: message, jobKey: key, retry })
  }
  const sourcePair: PreviewPair = { key: `source:${sourceUrl}`, referenceUrl: sourceUrl, referenceTrim: trim, sourceStart: trim?.start ?? 0, aspectRatio, referenceLabel: effect === 'transition' ? 'Original A' : undefined }
  const shown = completed ?? sourcePair
  const updating = lifecycle.status === 'working'
  const failure = lifecycle.status === 'error'
  const loading = updating || (active && preparingSource)
  const showingSample = completed && sampleKey.current === completed.key
  const stageMessage = showingSample && loading ? 'Opening frames · preparing full preview'
    : updating ? (completed ? 'Updating preview · showing previous result' : 'Preparing preview')
    : active && preparingSource ? 'Preparing clip'
    : active && !job ? `Load clip B for preview.${completed ? ' Showing previous result.' : ''}`
    : !failure && !comparisonEnabled && !completed ? 'Waiting for preview' : ''
  const note = comparisonEnabled && completed ? completed.comparisonNote
    ?? (!completed.matchedReference ? 'Equal elapsed time. Original holds its last frame.' : '') : ''
  return (
    <div className="effect-preview">
      <PreviewComparison pair={shown} pendingPair={pending} active={active} comparisonEnabled={comparisonEnabled}
        seekTime={seekTime === undefined ? undefined : Math.max(0, seekTime - (shown.sourceStart ?? shown.referenceTrim?.start ?? 0))}
        stageOverlay={stageMessage ? <div className={`effect-preview-activity${!comparisonEnabled && !completed ? ' effect-preview-activity-empty' : ''}`} role={loading || !job ? 'status' : undefined}>
          {loading && <LoaderCircle size={13} className="effect-preview-spinner" aria-hidden="true" />}
          {stageMessage}
        </div> : (failure || note) ? <div className="effect-preview-activity effect-preview-status">
          <span title={failure ? lifecycle.error ?? undefined : undefined} role={failure ? 'alert' : undefined}>{failure ? `${lifecycle.error}${completed ? ' · showing previous result' : ''}` : note}</span>
          {failure && <button type="button" onClick={() => setRetry((value) => value + 1)}>Retry preview</button>}
        </div> : undefined}
        onReady={accept} onError={failMedia} />
    </div>
  )
}
