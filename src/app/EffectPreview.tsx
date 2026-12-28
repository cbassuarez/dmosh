import { useEffect, useMemo, useRef, useState } from 'react'
import type { MoshEffect, MoshOptions, Range } from '../mosh/datamosh'
import { processMoshQueued } from '../mosh/processQueue'
import { getComparisonNote, getRenderReference } from '../mosh/renderArtifacts'
import type { EffectMask, FrameInterval } from '../mosh/selection'
import { renderKey } from './renderKey'
import PreviewComparison, { type PreviewPair } from './PreviewComparison'
import { PREVIEW_MAX_DIMENSION } from '../mosh/mediaPreparation'

const EDIT_DEBOUNCE_MS = 120
const MAX_RECENT_PREVIEWS = 2
const MAX_PAIR_BYTES = 8 * 1024 * 1024

// renderArtifacts keeps the matched original and any comparison note keyed by
// the result Blob. Keep only that Blob, never a File input or a playback URL.
function rememberPreview(recent: Map<string, Blob>, key: string, result: Blob) {
  if ('__TAURI_INTERNALS__' in window) return
  if (result.size + (getRenderReference(result)?.size ?? 0) > MAX_PAIR_BYTES) return
  recent.delete(key)
  recent.set(key, result)
  if (recent.size > MAX_RECENT_PREVIEWS) recent.delete(recent.keys().next().value!)
}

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
  opening?: { start: number; end: number }
  onOpeningSettled?: () => void
  onLifecycleChange?: (lifecycle: PreviewLifecycle) => void
  /** Duration of the preview on screen, or null while none is current. */
  onPreviewLength?: (seconds: number | null) => void
  aspectRatio?: number
  seekTime?: number
  repeat: number
  dropI: boolean
  dropP: boolean
  seed: number
}

interface PreviewJob {
  key: string
  openingKey?: string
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
  opening,
  onOpeningSettled,
  onLifecycleChange,
  onPreviewLength,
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
  const pendingRef = useRef<{ pair: PreviewPair; result: Blob } | null>(null)
  const recent = useRef(new Map<string, Blob>())
  const ownedUrls = useRef(new Set<string>())
  const failedRef = useRef<{ key: string; retry: number; error: string } | null>(null)
  const shouldRun = active && enabled
  const inspectingSource = preparingSource && seekTime !== undefined
  const lastStartedEffect = useRef<MoshEffect>()
  const currentAspectRatio = useRef(aspectRatio)
  currentAspectRatio.current = aspectRatio

  const openingOnly = !!opening && preparingSource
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
    const inputs = effect === 'transition' ? [clipA, clipB!] : [clipA]
    const openingOptions = opening && { ...options, frameRange: undefined, trim: opening }
    const requested = openingOnly && openingOptions ? openingOptions : options
    return {
      key: renderKey(inputs, requested),
      openingKey: openingOptions ? renderKey(inputs, openingOptions) : undefined,
      inputs,
      options: requested,
      sourceStart: sectionStart ?? options.trim?.start,
    }
  }, [clipA, clipB, compression, motionBlackBackground, dropI, dropP, effect, intensity, range, frameRange, trimToFrameRange, sectionStart, mask, repeat, seed, trim, openingOnly, opening])
  const currentJob = useRef(job)
  currentJob.current = job
  const lifecycle = !shouldRun || !job ? IDLE
    : preview.jobKey !== job.key || preview.retry !== retry || preview.status === 'idle' ? PREPARING : preview
  useEffect(() => { onLifecycleChange?.(lifecycle) }, [lifecycle, onLifecycleChange])
  useEffect(() => {
    if (openingOnly && (lifecycle.status === 'done' || lifecycle.status === 'error')) onOpeningSettled?.()
  }, [openingOnly, lifecycle.status, onOpeningSettled])

  useEffect(() => {
    const cache = recent.current
    return () => cache.clear()
  }, [clipA, clipB])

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
      // An early Section edit seeks the full original. Retire the short
      // opening so it cannot reappear while the selected result renders.
      if (inspectingSource) {
        completedRef.current = null
        setCompleted(null)
      }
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
    const cached = recent.current.get(job.key)
    setPreview({ ...PREPARING, jobKey: job.key, retry })
    const start = () => {
      lastStartedEffect.current = job.options.effect
      if (!cached) setPreview((current) => ({ ...current, phase: 'queued' }))
      const render = cached ? Promise.resolve(cached) : processMoshQueued(job.inputs, job.options, (progress, phase) => {
        if (!controller.signal.aborted) {
          setPreview((current) => ({ ...current, progress, phase: phase.toLowerCase() }))
        }
      }, controller.signal)
      void render.then((blob) => {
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
        pendingRef.current = { pair: candidate, result: blob }
        setPending(candidate)
        setPreview({ status: 'working', progress: 1, phase: 'loading preview', error: null, jobKey: job.key, retry })
      }).catch((error: unknown) => {
        if (controller.signal.aborted) return
        recent.current.delete(job.key)
        const message = error instanceof Error ? error.message : 'Preview render failed'
        failedRef.current = { key: job.key, retry, error: message }
        setPreview((current) => ({
          ...current, status: 'error', progress: 0, phase: '',
          error: message,
        }))
      })
    }
    // A new effect starts at once; slider drags on one effect share a brief
    // debounce. Superseded renders are cancelled by the abort below.
    const timer = window.setTimeout(start, !cached && lastStartedEffect.current === job.options.effect ? EDIT_DEBOUNCE_MS : 0)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [job, shouldRun, retry, inspectingSource])

  const accept = (key: string, durations?: { result?: number }) => {
    const candidate = pendingRef.current
    if (!shouldRun || !candidate || candidate.pair.key !== key || currentJob.current?.key !== key) return
    // Admit only after the viewer has decoded the requested preview. A hit
    // follows this same path with fresh URLs and must pass the same checks.
    rememberPreview(recent.current, key, candidate.result)
    completedRef.current = candidate.pair
    pendingRef.current = null
    failedRef.current = null
    setCompleted(candidate.pair)
    setPending(null)
    setPreview({ status: 'done', progress: 1, phase: '', error: null, jobKey: key, retry })
    const seconds = durations?.result
    onPreviewLength?.(seconds !== undefined && Number.isFinite(seconds) ? seconds : null)
  }
  const failMedia = (key: string, message: string) => {
    const candidateFailed = pendingRef.current?.pair.key === key
    if (currentJob.current?.key !== key || (!candidateFailed && completedRef.current?.key !== key)) return
    recent.current.delete(key)
    failedRef.current = { key, retry, error: message }
    if (candidateFailed) { pendingRef.current = null; setPending(null) }
    // A failed visible pair would otherwise occupy the retry's identical key.
    else { completedRef.current = null; setCompleted(null) }
    setPreview({ status: 'error', progress: 0, phase: '', error: message, jobKey: key, retry })
  }
  const sourcePair: PreviewPair = { key: `source:${sourceUrl}`, referenceUrl: sourceUrl, referenceTrim: trim, sourceStart: trim?.start ?? 0, aspectRatio, referenceLabel: effect === 'transition' ? 'Original A' : undefined }
  const shown = inspectingSource ? sourcePair : completed ?? sourcePair
  const failure = lifecycle.status === 'error' && !openingOnly
  // Only play the source or an explicitly labelled opening for this exact
  // recipe. Stale previews must still pause and blank their clocks on edits.
  const showingOpening = !!completed && completed.key === job?.openingKey
  const showOriginal = inspectingSource || (!completed && (!!opening || seekTime !== undefined))
  const busy = !showOriginal && !showingOpening && (lifecycle.status === 'working' || (active && preparingSource && !failure))
  useEffect(() => { if (busy) onPreviewLength?.(null) }, [busy, onPreviewLength])
  // The editor readout owns progress. Keep the picture clear except for
  // failures and notes explaining the footage that's actually on screen.
  const note = active && !job && completed ? 'Showing previous result.' : comparisonEnabled && completed?.comparisonNote
  return (
    <div className="effect-preview">
      <PreviewComparison pair={shown} pendingPair={pending} active={active} busy={busy} comparisonEnabled={showOriginal || comparisonEnabled}
        resultLabel={showingOpening ? 'Opening preview' : 'Preview'}
        seekTime={seekTime === undefined ? undefined : Math.max(0, seekTime - (shown.sourceStart ?? shown.referenceTrim?.start ?? 0))}
        stageOverlay={!busy && (failure || note) ? <div className="effect-preview-activity effect-preview-status">
          <span title={failure ? lifecycle.error ?? undefined : undefined} role={failure ? 'alert' : undefined}>{failure ? `${lifecycle.error}${completed ? ' · showing previous result' : ''}` : note}</span>
          {failure && <button type="button" onClick={() => setRetry((value) => value + 1)}>Retry preview</button>}
        </div> : undefined}
        onReady={accept} onError={failMedia} />
    </div>
  )
}
