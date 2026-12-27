import { forwardRef, useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import { useOutputFrameStep } from './useOutputFrameStep'
import { observePlayback, useTransportClock, type PlaybackClock } from './playbackClock'
import './previewComparison.css'
import './playPause.css'
import './adaptiveTransport.css'
import TransportClock from './TransportClock'

export interface PreviewPair {
  key: string
  referenceUrl: string
  resultUrl?: string
  referenceTrim?: { start: number; end: number }
  matchedReference?: boolean
  aspectRatio?: number
  sourceStart?: number
  comparisonNote?: string
  referenceLabel?: string
}

interface Props {
  pair: PreviewPair
  pendingPair?: PreviewPair | null
  active?: boolean
  /** A newer preview is rendering: hold, dim and blank the clock. */
  busy?: boolean
  comparisonEnabled?: boolean
  seekTime?: number
  resultLabel?: string
  stageOverlay?: ReactNode
  onReady?: (key: string, durations: { result?: number; reference?: number }) => void
  onError?: (key: string, message: string) => void
}

interface MediaPair {
  reference: HTMLVideoElement | null
  result: HTMLVideoElement | null
  notified: boolean
}

/** The transparent transport belongs to the picture. Keyboard focus reveals it
 * immediately, while a touch holds it open until the gesture finishes. */
export const TransportSurface = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<'div'>>(function TransportSurface({
  className = '', onPointerDownCapture, onPointerUpCapture, onPointerCancelCapture, onPointerEnter, onPointerLeave, ...props
}, ref) {
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const [touchOpen, setTouchOpen] = useState(false)
  const [pointerFocus, setPointerFocus] = useState(false)
  const [hovered, setHovered] = useState(false)
  useEffect(() => {
    if (!pointerFocus) return
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Tab' || document.activeElement?.closest('.preview-transport-surface')) setPointerFocus(false)
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [pointerFocus])
  useEffect(() => () => clearTimeout(timer.current), [])
  const scheduleHide = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch' || event.pointerType === 'pen') {
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setTouchOpen(false), 2600)
    }
  }
  return <div {...props} ref={ref} className={`preview-transport-surface ${className}`}
    data-hover-transport={hovered || undefined} data-touch-transport={touchOpen || undefined} data-pointer-focus={pointerFocus || undefined}
    onPointerDownCapture={(event) => {
      setPointerFocus(true)
      if (event.pointerType === 'touch' || event.pointerType === 'pen') {
        clearTimeout(timer.current)
        setTouchOpen(true)
      }
      onPointerDownCapture?.(event)
    }}
    onPointerEnter={(event) => { setHovered(event.pointerType === 'mouse'); onPointerEnter?.(event) }}
    onPointerLeave={(event) => { setHovered(false); onPointerLeave?.(event) }}
    onPointerUpCapture={(event) => { scheduleHide(event); onPointerUpCapture?.(event) }}
    onPointerCancelCapture={(event) => { scheduleHide(event); onPointerCancelCapture?.(event) }} />
})

interface TransportProps {
  playing: boolean
  clock: PlaybackClock
  onToggle: () => void
  onSeek: (seconds: number) => void
  onStep?: (direction: -1 | 1) => void
  disabled?: boolean
  /** Show no position or length, e.g. while the media is being replaced. */
  blank?: boolean
  label?: string
  children?: ReactNode
}

export function PreviewTransport({ playing, clock, onToggle, onSeek, onStep, disabled, blank = false, label = 'preview', children }: TransportProps) {
  useLayoutEffect(() => clock.enable(!disabled, blank), [disabled, blank, clock])
  const title = label.charAt(0).toUpperCase() + label.slice(1)
  const button = (name: string, glyph: string, action: () => void) => (
    <button type="button" disabled={disabled} aria-label={name} title={name} onClick={(event) => {
      const spill = event.currentTarget.querySelector('.preview-light-spill')
      if (spill?.animate && !window.matchMedia?.('(prefers-reduced-motion: reduce), (forced-colors: active)').matches) {
        for (const animation of spill.getAnimations()) animation.cancel()
        spill.animate([{ opacity: 0 }, { opacity: 0.18, offset: 0.28 }, { opacity: 0 }], { duration: 140, easing: 'ease-out' })
      }
      action()
    }}>
      {glyph === 'play-pause'
        ? <span className="play-pause" data-playing={playing} aria-hidden="true"><i /><i /></span>
        : <span className="preview-light" data-glyph={glyph} aria-hidden="true"><i className="preview-light-spill" /><i className="preview-light-core" /></span>}
    </button>
  )
  return <div className="preview-comparison-transport" role="group" aria-label={`${title} transport`}>
    {onStep && button('Previous frame', 'previous', () => onStep(-1))}
    {button(`${playing ? 'Pause' : 'Play'} ${label}`, 'play-pause', onToggle)}
    {onStep && button('Next frame', 'next', () => onStep(1))}
    <span className="transport-seek"><input ref={clock.range} type="range" aria-label={`${title} position`} min={0} step={0.001} defaultValue={0}
      onChange={(event) => onSeek(event.currentTarget.valueAsNumber)}
      onKeyDown={(event) => {
        // Preserve the original hundredth-second arrow-key nudge.
        const direction = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key]
        if (direction && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          event.preventDefault()
          const range = event.currentTarget
          onSeek(Math.max(0, Math.min(Number(range.max), range.valueAsNumber + direction * 0.01)))
        }
      }} /><i className="transport-seek-ink" aria-hidden="true" /></span>
    <TransportClock ref={clock.readout} label="0:00.00 / 0:00.00" />
    {children}
  </div>
}

const endOf = (video: HTMLVideoElement, limit?: number) => Math.max(0, Math.min(
  Number.isFinite(video.duration) ? video.duration : Infinity,
  limit ?? Infinity,
) - 0.001)
const hasReference = (pair: PreviewPair) => !pair.comparisonNote && !!pair.referenceUrl

/** Both images occupy one fitted rectangle; output time owns the transport. */
export default function PreviewComparison({ pair, pendingPair, active: visible = true, busy = false, comparisonEnabled = true, seekTime, resultLabel = 'Preview', stageOverlay, onReady, onError }: Props) {
  const slot = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const media = useRef(new Map<string, MediaPair>())
  const pointer = useRef<number | null>(null)
  const [position, setPosition] = useState(50)
  const [playing, setPlaying] = useState(() => !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  const clock = useTransportClock()
  const [reportedRatio, setReportedRatio] = useState(16 / 9)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [playbackNote, setPlaybackNote] = useState('')
  const callbacks = useRef({ onReady, onError })
  callbacks.current = { onReady, onError }
  // Held media keeps its position but never plays while busy.
  const active = visible && !busy
  const ratio = pair.aspectRatio && Number.isFinite(pair.aspectRatio) && pair.aspectRatio > 0 ? pair.aspectRatio : reportedRatio

  const elements = useCallback((key: string) => {
    let value = media.current.get(key)
    if (!value) {
      value = { reference: null, result: null, notified: false }
      media.current.set(key, value)
    }
    return value
  }, [])

  useLayoutEffect(() => {
    const element = slot.current
    if (!element) return
    const fit = () => {
      const { width, height } = element.getBoundingClientRect()
      if (!(width > 0 && height > 0)) return
      const fittedWidth = Math.min(width, height * ratio)
      const fittedHeight = fittedWidth / ratio
      setSize((current) => current?.width === fittedWidth && current.height === fittedHeight
        ? current : { width: fittedWidth, height: fittedHeight })
    }
    fit()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', fit)
      return () => window.removeEventListener('resize', fit)
    }
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ratio])

  const ready = useCallback((candidate: PreviewPair) => {
    const value = elements(candidate.key)
    const needsReference = comparisonEnabled && hasReference(candidate)
    if ((needsReference && (!value.reference || value.reference.readyState < 2 || value.reference.seeking)) || (candidate.resultUrl && (!value.result || value.result.readyState < 2 || value.result.seeking))) return
    const image = needsReference ? value.reference : value.result
    if (!image) return
    if (candidate.key === pair.key && image?.videoWidth && image.videoHeight) {
      setReportedRatio(image.videoWidth / image.videoHeight)
    }
    if (!value.notified) {
      value.notified = true
      const seconds = (video: HTMLVideoElement | null) => video && Number.isFinite(video.duration) ? video.duration : undefined
      callbacks.current.onReady?.(candidate.key, { result: seconds(value.result), reference: seconds(value.reference) })
    }
  }, [comparisonEnabled, elements, pair.key])

  useEffect(() => {
    // The result may already be decoded while the reference is still loading.
    if (!comparisonEnabled && pendingPair) ready(pendingPair)
  }, [comparisonEnabled, pendingPair, ready])

  const seek = (value: number) => {
    const videos = media.current.get(pair.key)
    if (!videos) return
    const start = pair.referenceTrim?.start ?? 0
    if (videos.result && Number.isFinite(videos.result.duration)) videos.result.currentTime = Math.min(value, endOf(videos.result))
    if (comparisonEnabled && videos.reference) {
      const referenceTime = Math.min(start + value, endOf(videos.reference, pair.referenceTrim?.end))
      if (Number.isFinite(referenceTime)) videos.reference.currentTime = referenceTime
    }
    clock.write(value)
  }

  const { step, cancel } = useOutputFrameStep({
    url: active ? pair.resultUrl : undefined,
    getTime: () => media.current.get(pair.key)?.result?.currentTime,
    pause: () => {
      setPlaying(false)
      const videos = media.current.get(pair.key)
      videos?.result?.pause()
      videos?.reference?.pause()
    },
    seek,
    onError: setPlaybackNote,
  })

  const metadata = (video: HTMLVideoElement, candidate: PreviewPair, original: boolean) => {
    const offset = original ? candidate.referenceTrim?.start ?? 0 : 0
    const elapsed = candidate.key === pair.key && seekTime !== undefined ? Math.max(0, seekTime) : 0
    const resultTime = original && candidate.key === pair.key ? media.current.get(candidate.key)?.result?.currentTime : undefined
    const target = Math.min(offset + (resultTime ?? elapsed), endOf(video, original ? candidate.referenceTrim?.end : undefined))
    if (Number.isFinite(target) && video.currentTime !== target) video.currentTime = target
    if (candidate.key === pair.key && seekTime !== undefined && (!original || comparisonEnabled)) { clock.write(elapsed); setPlaying(false) }
    if ((original || candidate.comparisonNote) && candidate.key === pair.key && video.videoWidth && video.videoHeight) setReportedRatio(video.videoWidth / video.videoHeight)
  }

  // The clock remembers its last length. Re-derive it from the media now on
  // screen in the same commit that swaps or releases it, so a previous
  // result's length is never painted beside the next one.
  useLayoutEffect(() => {
    const videos = media.current.get(pair.key)
    const result = videos?.result
    const master = result ?? (comparisonEnabled ? videos?.reference : null)
    if (!master || !Number.isFinite(master.duration)) { clock.write(0, 0); return }
    const offset = result ? 0 : pair.referenceTrim?.start ?? 0
    const end = endOf(master, result ? undefined : pair.referenceTrim?.end)
    clock.write(Math.max(0, master.currentTime - offset), Math.max(0, end + 0.001 - offset))
  }, [pair.key, pair.referenceTrim?.start, pair.referenceTrim?.end, busy, comparisonEnabled, clock])

  useEffect(() => {
    const videos = media.current.get(pair.key)
    const reference = comparisonEnabled ? videos?.reference : null
    const result = videos?.result
    const master = result ?? reference
    if (!master) return
    const image = videos?.reference?.videoWidth ? videos.reference : result
    if (image?.videoWidth && image.videoHeight) setReportedRatio(image.videoWidth / image.videoHeight)
    const offset = result ? 0 : pair.referenceTrim?.start ?? 0
    let disposed = false
    const play = (video: HTMLVideoElement) => {
      void video.play().catch(error => {
        if (!disposed && error?.name !== 'AbortError') {
          setPlaying(false)
          setPlaybackNote('Press Play to start preview.')
        }
      })
    }
    const pauseAll = () => { reference?.pause(); result?.pause() }
    const tick = () => {
      if (disposed) return
      const masterEnd = endOf(master, result ? undefined : pair.referenceTrim?.end)
      const elapsed = Math.max(0, master.currentTime - offset)
      const referenceTarget = reference ? Math.min((pair.referenceTrim?.start ?? 0) + elapsed, endOf(reference, pair.referenceTrim?.end)) : 0
      const shouldPlay = active && playing && !document.hidden
      if (shouldPlay && (master.ended || master.currentTime >= masterEnd)) {
        master.currentTime = offset
        if (reference) reference.currentTime = pair.referenceTrim?.start ?? 0
        play(master)
        if (result && reference) play(reference)
      } else if (result && reference && Number.isFinite(referenceTarget)) {
        if (!reference.seeking && Math.abs(reference.currentTime - referenceTarget) > 0.033) reference.currentTime = referenceTarget
        const holding = referenceTarget >= endOf(reference, pair.referenceTrim?.end) - 0.01
        if (!shouldPlay || holding) reference.pause()
        else if (reference.paused && reference.readyState >= 2) play(reference)
      }
      clock.write(Math.max(0, master.currentTime - offset), Number.isFinite(masterEnd) ? Math.max(0, masterEnd + 0.001 - offset) : 0)
    }
    if (reference && reference.readyState >= 1) {
      const referenceTime = Math.min((pair.referenceTrim?.start ?? 0) + (result?.currentTime ?? 0), endOf(reference, pair.referenceTrim?.end))
      if (result || reference.currentTime < referenceTime) reference.currentTime = referenceTime
    }
    if (active && playing && !document.hidden) { play(master); if (result && reference) play(reference) } else pauseAll()
    const visibility = () => {
      if (document.hidden) pauseAll()
      else if (active && playing) { play(master); if (result && reference) play(reference) }
    }
    document.addEventListener('visibilitychange', visibility)
    const trackedVideos = result && reference ? [result, reference] : [master]
    const stopClock = observePlayback(trackedVideos, () => master, () => active && playing, tick)
    return () => {
      disposed = true
      stopClock()
      document.removeEventListener('visibilitychange', visibility)
      pauseAll()
    }
  }, [active, comparisonEnabled, pair.key, pair.referenceTrim?.start, pair.referenceTrim?.end, playing, clock])

  useEffect(() => {
    if (seekTime === undefined || !Number.isFinite(seekTime)) return
    cancel()
    const value = media.current.get(pair.key)
    const master = value?.result ?? value?.reference
    if (!value || !master || master.readyState < 1) return
    const elapsed = Math.max(0, seekTime)
    if (value.result && Number.isFinite(value.result.duration)) value.result.currentTime = Math.min(elapsed, endOf(value.result))
    if (value.reference) value.reference.currentTime = Math.min((pair.referenceTrim?.start ?? 0) + elapsed, endOf(value.reference, pair.referenceTrim?.end))
    clock.write(elapsed)
    setPlaying(false)
  }, [seekTime, pair.key, pair.referenceTrim?.start, pair.referenceTrim?.end, cancel, clock])

  useEffect(() => {
    const keep = new Set([pair.key, pendingPair?.key])
    for (const key of media.current.keys()) if (!keep.has(key)) media.current.delete(key)
  }, [pair.key, pendingPair?.key])

  const setFromPointer = (event: PointerEvent<HTMLInputElement>) => {
    const bounds = stage.current?.getBoundingClientRect()
    if (bounds && bounds.width > 0) setPosition(Math.round(Math.max(0, Math.min(100, (event.clientX - bounds.left) / bounds.width * 100))))
  }
  const layers = pendingPair && pendingPair.key !== pair.key ? [pair, pendingPair] : [pair]
  const stageStyle = { '--preview-split': `${position}%`, width: size?.width, height: size?.height, aspectRatio: ratio } as CSSProperties
  const originalVisible = comparisonEnabled && hasReference(pair)
  const hasPlayableMedia = originalVisible || !!pair.resultUrl

  return (
    <div className="preview-comparison" aria-label={originalVisible ? 'Original and preview comparison' : 'Preview playback'}>
      <div className="preview-comparison-slot" ref={slot}>
        <TransportSurface className="preview-comparison-stage" ref={stage} style={stageStyle} data-busy={busy || undefined} aria-busy={busy || undefined}>
          {layers.map((candidate) => (
            <div key={candidate.key} className="preview-comparison-layer" data-preview-pair={candidate.key} aria-hidden={candidate.key !== pair.key || undefined} style={{ visibility: candidate.key === pair.key ? 'visible' : 'hidden' }}>
              {hasReference(candidate) && (comparisonEnabled || candidate.resultUrl) && <video ref={(node) => { elements(candidate.key).reference = node }} src={candidate.referenceUrl} muted playsInline preload="auto" aria-label={comparisonEnabled ? 'Original preview' : undefined} aria-hidden={!comparisonEnabled || undefined} style={{ display: comparisonEnabled ? undefined : 'none' }} className="preview-comparison-video"
                onLoadedMetadata={(event) => metadata(event.currentTarget, candidate, true)}
                onLoadedData={() => ready(candidate)} onSeeked={() => ready(candidate)} onError={comparisonEnabled ? () => callbacks.current.onError?.(candidate.key, 'Could not load the preview reference.') : undefined} />}
              {candidate.resultUrl && <video ref={(node) => { elements(candidate.key).result = node }} src={candidate.resultUrl} muted playsInline preload="auto" aria-label={`${resultLabel} video`} className={`preview-comparison-video${comparisonEnabled && hasReference(candidate) ? ' preview-comparison-result' : ''}`}
                onLoadedMetadata={(event) => metadata(event.currentTarget, candidate, false)}
                onLoadedData={() => ready(candidate)} onSeeked={() => ready(candidate)} onError={() => callbacks.current.onError?.(candidate.key, 'Could not load the processed preview.')} />}
            </div>
          ))}
          {pair.resultUrl && originalVisible && <>
            <div className="preview-comparison-divider" aria-hidden="true"><span>↔</span></div>
            <input type="range" min={0} max={100} value={position} aria-label="Original and preview split" aria-valuetext={`${position}% original, ${100 - position}% ${resultLabel.toLowerCase()}`} className="preview-comparison-wipe"
              onChange={(event) => setPosition(Number(event.target.value))}
              onPointerDown={(event) => {
                if (event.isPrimary === false || (event.pointerType === 'mouse' && event.button !== 0)) return
                event.preventDefault()
                pointer.current = event.pointerId
                event.currentTarget.focus({ preventScroll: true })
                event.currentTarget.setPointerCapture?.(event.pointerId)
                setFromPointer(event)
              }}
              onPointerMove={(event) => { if (event.pointerId === pointer.current) setFromPointer(event) }}
              onPointerUp={() => { pointer.current = null }} onPointerCancel={() => { pointer.current = null }} onLostPointerCapture={() => { pointer.current = null }} />
          </>}
          {(originalVisible || (pair.resultUrl && resultLabel === 'Opening preview')) && (
            <div className="preview-comparison-labels" aria-hidden="true">
              {originalVisible && <span>{pair.referenceLabel ?? 'Original'}</span>}
              {pair.resultUrl && <span>{resultLabel}</span>}
            </div>
          )}
          {stageOverlay}
          <PreviewTransport playing={playing} clock={clock} disabled={!hasPlayableMedia || busy} blank={busy}
            onToggle={() => { cancel(); setPlaybackNote(''); setPlaying((value) => !value) }}
            onSeek={(seconds) => { cancel(); seek(seconds) }} onStep={pair.resultUrl ? step : undefined} />
        </TransportSurface>
      </div>
      <span className="sr-only" role={playbackNote ? 'status' : undefined}>{playbackNote}</span>
    </div>
  )
}
