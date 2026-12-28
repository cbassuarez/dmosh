import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Download, RotateCcw, Dices, AlertTriangle, ArrowLeft, X, Github, Info, Heart } from 'lucide-react'
import { ActivityReadout, type Readout } from './ActivityReadout'
import type { MoshEffect, MoshOptions } from '../mosh/datamosh'
import { CODEC_COMPRESSION, usesCodecCompression } from '../mosh/codecCompression'
import type { EffectMask, FrameInterval } from '../mosh/selection'
import type { FrameTimeline } from '../mosh/frameTimeline'
import { inspectSourceTimeline } from '../mosh/sourceFrames'
import { inspectInBackground, openingPlan, openingWindow } from './openingPreview'
import { getRenderReference } from '../mosh/renderArtifacts'
import MaskEditor from './MaskEditor'
import EffectPreview, { type PreviewLifecycle } from './EffectPreview'
import EffectControl from './EffectControl'
import EffectDemo from './EffectDemo'
import DetentedSlider from './DetentedSlider'
import { DEFAULT_EFFECT_VALUES, toIntensity } from './effectControls'
import ClipSection from './ClipSection'
import { renderKey } from './renderKey'
import TakeComparison from './TakeComparison'
import TakePlayer from './TakePlayer'
import { describeMedia, formatTime, inspectMedia, type MediaInfo } from './mediaInfo'
import { describeTakeParameters, snapshotRecipe, takeFilename, type Take } from './takes'
import StartModal from './StartModal'
import { processMoshQueued } from '../mosh/processQueue'
import { getLicenseStatus, activateLicense, type LicenseStatus } from '../mosh/license'
import { useLatestRelease } from './useLatestRelease'
import { useDesktopUpdates } from './useDesktopUpdates'
import UpdateNotice from './UpdateNotice'
import './gelControls.css'
import { EmptyClipPanel, FilmGrid, MobileDock, MobileTopBar, RenderPanel, TakePanel, TuneHeader, VideoPickButton } from './MobileEditor'
import { useMobileLayout, useUniformFit, type MobileTab } from './mobileLayout'
import { effectValueText } from './effectControls'
import { MoshSprite } from './sprite/MoshSprite'
import { loadTransitionExample } from './transitionExample'
import { useClipImport, videoAccept } from './useClipImport'

type Status = 'idle' | 'choosing' | 'working' | 'saving' | 'done' | 'error'
type View = 'preview' | 'b' | 'output' | 'kept' | 'compare'

interface EffectDef {
  id: MoshEffect
  name: string
  blurb: string
  clips: 1 | 2
  gpu?: boolean
}

// Technical names that surface the mechanism.
const EFFECTS: EffectDef[] = [
  { id: 'flow', name: 'Optical-flow warp', blurb: 'Computes per-pixel motion and feeds it back through a warp — a liquid melt, on the GPU.', clips: 1, gpu: true },
  { id: 'bloom', name: 'P-frame duplication', blurb: 'Duplicates predicted frames so their motion re-applies — the continuous codec melt.', clips: 1 },
  { id: 'bloomBurst', name: 'Peak-frame repeat', blurb: 'Repeats the single highest-residual P-frame many times — one explosive pulse.', clips: 1 },
  { id: 'stutter', name: 'Interval repeat', blurb: 'Repeats frames at a fixed interval — freeze, jump, echo.', clips: 1 },
  { id: 'shuffle', name: 'P-frame shuffle', blurb: 'Reorders predicted frames at random so motion is applied out of sequence.', clips: 1 },
  { id: 'sort', name: 'Residual sort', blurb: 'Orders predicted frames by encoded size (≈ motion energy).', clips: 1 },
  { id: 'reverse', name: 'P-frame reversal', blurb: 'Plays the predicted-frame motion backward over the footage.', clips: 1 },
  { id: 'transition', name: 'I-frame removal', blurb: 'Strips I/P frames at the cut between two clips so A melts into B.', clips: 2 },
  { id: 'motionExtraction', name: 'Motion lens', blurb: 'Compares frames at different times to isolate motion and changes in light.', clips: 1 },
]

const REPEAT_TICKS = Array.from({ length: 16 }, (_, i) => ({ value: i + 1, label: [1, 4, 8, 12, 16].includes(i + 1) ? String(i + 1) : undefined }))
const COMPRESSION_TICKS = Array.from({ length: CODEC_COMPRESSION.max - CODEC_COMPRESSION.min + 1 }, (_, i) => {
  const value = CODEC_COMPRESSION.min + i
  return { value, label: String(value) }
})
const RANDOMIZED: ReadonlySet<MoshEffect> = new Set<MoshEffect>(['shuffle'])
const SOFT_SIZE_WARN = 40 * 1024 * 1024
const GITHUB_URL = 'https://github.com/cbassuarez/dmosh'
const RELEASE_URL = `${GITHUB_URL}/releases/latest`
const BUY_URL = 'https://dmosh.com/buy/'
const ABOUT_URL = 'https://dmosh.com/about/'
const SPONSOR_URL = 'https://github.com/sponsors/cbassuarez'
const STARTED_KEY = 'dmosh:started:v1'

// Open a URL in the system browser. The Tauri webview blocks `target=_blank` /
// window.open, so on desktop we route external links through the opener plugin.
async function openExternal(url: string) {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    const { openUrl } = await import('@tauri-apps/plugin-opener')
    await openUrl(url)
  } else {
    window.open(url, '_blank', 'noopener')
  }
}

function prettySize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
const randomSeed = () => Math.floor(Math.random() * 0x7fffffff)

/** One finite light response per activation. A keyboard or menu export uses
 * the same feedback as a click, even when the render disables the button. */
function flashGel(light: HTMLElement | null, outgoing = false) {
  if (!light?.animate || window.matchMedia?.('(prefers-reduced-motion: reduce), (forced-colors: active)').matches) return
  for (const animation of light.getAnimations()) if (animation.id === 'gel-response') animation.cancel()
  const dark = 'drop-shadow(0 0 0 transparent)'
  const keyframes = outgoing
    ? [{ filter: 'drop-shadow(0 0 6px var(--gel-spill))' }, { filter: dark }]
    : [{ filter: dark }, { filter: 'drop-shadow(0 0 2px var(--gel-spill))', offset: 0.29 }, { filter: dark }]
  light.animate(keyframes, { duration: outgoing ? 400 : 140, easing: 'linear', id: 'gel-response' })
}

/** Contact is visual only. The native button retains its normal activation
 * timing, including opening the save dialog directly inside a click. */
function ExportKey({ disabled, busy, label, desktop, light, onActivate, compact = false }: {
  disabled: boolean; busy: boolean; label: string; desktop: boolean
  light: React.RefObject<HTMLSpanElement>; onActivate: () => void; compact?: boolean
}) {
  const [phase, setPhase] = useState<'flush' | 'proud' | 'down'>('flush')
  const contact = useRef<{ source: string | number; start: number } | null>(null)
  const returnTimer = useRef<ReturnType<typeof setTimeout>>()
  const releasedAt = useRef(-Infinity)
  const clear = useCallback(() => {
    clearTimeout(returnTimer.current)
    returnTimer.current = undefined
    contact.current = null
    setPhase('flush')
  }, [])
  const press = (source: string | number) => {
    clearTimeout(returnTimer.current)
    returnTimer.current = undefined
    contact.current = { source, start: performance.now() }
    setPhase('down')
  }
  const release = useCallback((source: string | number) => {
    const held = contact.current
    if (held?.source !== source) return
    releasedAt.current = performance.now()
    const remaining = 85 - (releasedAt.current - held.start)
    contact.current = null
    if (remaining > 0 && !window.matchMedia?.('(prefers-reduced-motion: reduce), (forced-colors: active)').matches) {
      returnTimer.current = setTimeout(clear, remaining)
    } else clear()
  }, [clear])
  useEffect(() => {
    // Enter can disable the key as soon as export begins. Listen for release
    // outside the button so a native disabling or focus change can't latch it.
    const pointer = (event: PointerEvent) => release(event.pointerId)
    const keyboard = (event: KeyboardEvent) => release(event.key)
    window.addEventListener('pointerup', pointer, true)
    window.addEventListener('pointercancel', clear)
    window.addEventListener('keyup', keyboard, true)
    window.addEventListener('blur', clear)
    return () => {
      clearTimeout(returnTimer.current)
      window.removeEventListener('pointerup', pointer, true)
      window.removeEventListener('pointercancel', clear)
      window.removeEventListener('keyup', keyboard, true)
      window.removeEventListener('blur', clear)
    }
  }, [clear, release])
  const approach = () => { if (!disabled && !contact.current && !returnTimer.current) setPhase('proud') }
  return <button type="button" disabled={disabled} aria-busy={busy || undefined} data-phase={phase}
    className="gel-export disabled:cursor-not-allowed"
    onPointerEnter={event => { if (event.pointerType === 'mouse') approach() }}
    onPointerLeave={() => { if (!returnTimer.current) clear() }}
    onFocus={event => { if (event.currentTarget.matches(':focus-visible')) approach() }}
    onBlur={() => { if (!contact.current && !returnTimer.current) clear() }}
    onPointerDown={event => { if (event.isPrimary && event.button === 0) press(event.pointerId) }}
    onKeyDown={event => {
      if (event.key === ' ' || event.key === 'Enter') {
        if (event.repeat) event.preventDefault()
        else press(event.key)
      }
    }}
    onClick={() => {
      if (!contact.current && !returnTimer.current && performance.now() - releasedAt.current > 40) {
        press('activate')
        release('activate')
      }
      onActivate()
    }}>
    <span className="gel-export-cap">
      <span className="gel-export-light" aria-hidden="true">
        <span ref={light} className={`gel-symbol gel-symbol-on ${desktop ? 'gel-send' : 'gel-download'}`} />
      </span>
      <span className={compact ? 'sr-only' : undefined}>{label}{desktop && label === 'Export' && <span aria-hidden="true">…</span>}</span>
    </span>
  </button>
}

function moveEffectFocus(event: React.KeyboardEvent<HTMLDivElement>) {
  const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End']
  if (!keys.includes(event.key)) return
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
  const current = buttons.indexOf(event.target as HTMLButtonElement)
  if (current < 0) return
  event.preventDefault()
  let next = (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
  if (event.key === 'Home') next = 0
  if (event.key === 'End') next = buttons.length - 1
  buttons[next].focus()
  buttons[next].click()
}

// A fresh accent hue each load — distinct identity per session, legible on white.
function randomAccent(): { base: string; soft: string } {
  const h = Math.floor(Math.random() * 360)
  return { base: `hsl(${h} 64% 45%)`, soft: `hsl(${h} 66% 38%)` }
}

export default function MoshApp() {
  const isDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  const releaseVersion = useLatestRelease()
  const mobile = useMobileLayout(isDesktop)
  const [mobileTab, setMobileTab] = useState<MobileTab>('clip')
  const [tuneTall, setTuneTall] = useState(false)
  const [codecOpen, setCodecOpen] = useState(false)
  const [sampleBusy, setSampleBusy] = useState(false)
  const [example, setExample] = useState<'idle' | 'loading' | 'ready' | 'failed'>(() =>
    !isDesktop && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('example') === 'transition'
      ? 'loading' : 'idle')
  const sampleRequest = useRef<AbortController>()
  const accent = useMemo(randomAccent, [])
  const accentVars = { '--accent': accent.base, '--accent-soft': accent.soft } as React.CSSProperties

  // Set the guide recipe before fetching. Subsequent edits belong to the user
  // even if a slow response arrives after they have changed a control.
  const [effect, setEffect] = useState<MoshEffect>(example === 'loading' ? 'transition' : 'bloom')
  const [effectValues, setEffectValues] = useState(() => ({
    ...DEFAULT_EFFECT_VALUES,
    transition: example === 'loading' ? 70 : DEFAULT_EFFECT_VALUES.transition,
  }))
  const intensity = toIntensity(effect, effectValues[effect]) ?? 0.7
  const [compression, setCompression] = useState<number>(example === 'loading' ? 6 : CODEC_COMPRESSION.default)
  const [motionBlackBackground, setMotionBlackBackground] = useState(false)
  const activeMotionBlackBackground = effect === 'motionExtraction' ? motionBlackBackground : undefined
  const [frameSelection, setFrameSelection] = useState<{ range: FrameInterval; throughEnd: boolean; seekOut: boolean }>()
  const [trimSection, setTrimSection] = useState(false)
  const [sourceFrames, setSourceFrames] = useState<{ file: File; timeline?: FrameTimeline; sourceTimeline?: FrameTimeline; error?: string; phase?: string; progress?: number; stalled?: boolean }>()
  const [openingStarted, setOpeningStarted] = useState<File>()
  const [openingReady, setOpeningReady] = useState<File>()
  const [mask, setMask] = useState<EffectMask>()
  const [maskEnabled, setMaskEnabled] = useState(false)
  const [maskOpen, setMaskOpen] = useState(false)
  const [comparisonEnabled, setComparisonEnabled] = useState(true)
  const [previewLifecycle, setPreviewLifecycle] = useState<PreviewLifecycle>()
  const [seed, setSeed] = useState(0x6d6f7368)
  const [keepAudio, setKeepAudio] = useState(example !== 'loading')
  const [dropI, setDropI] = useState(true)
  const [dropP, setDropP] = useState(false)
  const [repeat, setRepeat] = useState(4)
  const [clipA, setClipA] = useState<File | null>(null)
  const [clipB, setClipB] = useState<File | null>(null)
  const [status, setStatus] = useState<Status>('idle')
  const [progress, setProgress] = useState(0)
  const [phase, setPhase] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [currentTake, setCurrentTake] = useState<Take | null>(null)
  const [keptTake, setKeptTake] = useState<Take | null>(null)
  const [view, setView] = useState<View>('preview')
  const [metadata, setMetadata] = useState<{ file: File; info: MediaInfo | null }>()
  const sourceInfo = metadata?.file === clipA ? metadata.info : null
  const takeNumber = useRef(0)
  const takeUrls = useRef(new Set<string>())
  const mounted = useRef(true)
  const selectedTake = view === 'kept' ? keptTake : currentTake
  const resultUrl = selectedTake?.url ?? null
  const resultSaved = selectedTake?.saved ?? false
  const activityRef = useRef({ exporting: false, unsaved: false })
  activityRef.current.unsaved = [currentTake, keptTake].some((take) => take && !take.saved)
  const updateBlockReason = () => {
    if (activityRef.current.exporting) return 'Wait for the export to finish.'
    if (activityRef.current.unsaved) return 'Save your result or reset it before restarting.'
    return null
  }
  const updates = useDesktopUpdates(isDesktop, updateBlockReason)
  const updateInstallingNow = updates.isInstalling
  const [license, setLicense] = useState<LicenseStatus>({ mode: 'unlocked', remaining: 0 })
  const [licenseKey, setLicenseKey] = useState('')
  const [activateError, setActivateError] = useState<string | null>(null)
  const [desktopOpen, setDesktopOpen] = useState(false)
  const [startOpen, setStartOpen] = useState(() => {
    // The phone's empty clip panel already offers the sample and both guides.
    if (isDesktop || mobile || example === 'loading') return false
    try {
      return localStorage.getItem(STARTED_KEY) !== '1'
    } catch {
      return true
    }
  })
  const sourcePickerRef = useRef<HTMLInputElement>(null)
  const sidebarRef = useRef<HTMLElement>(null)
  const monitorRef = useRef<HTMLElement>(null)
  const exportLightRef = useRef<HTMLSpanElement>(null)
  const [roomForTimeline, setRoomForTimeline] = useState(false)

  const closeStart = useCallback(() => {
    try { localStorage.setItem(STARTED_KEY, '1') } catch { /* Storage may be disabled. */ }
    setStartOpen(false)
    requestAnimationFrame(() => sourcePickerRef.current?.focus())
  }, [])

  useEffect(() => {
    void getLicenseStatus().then(setLicense)
  }, [])

  useEffect(() => {
    if (example !== 'loading') return
    const request = new AbortController()
    sampleRequest.current = request
    const timeout = setTimeout(() => {
      request.abort()
      setExample('failed')
    }, 30000)
    void loadTransitionExample(request.signal).then(([a, b]) => {
      if (request.signal.aborted) return
      setClipA(a)
      setClipB(b)
      setMobileTab('tune')
      setTuneTall(true)
      setExample('ready')
    }).catch(() => {
      if (!request.signal.aborted) setExample('failed')
    }).finally(() => clearTimeout(timeout))
    return () => {
      clearTimeout(timeout)
      request.abort()
    }
  }, [example])

  function chooseSource(slot: 'A' | 'B', file: File, timeline?: FrameTimeline) {
    if (updateInstallingNow() || activityRef.current.exporting) return
    // Picking either input supersedes the pending sample pair immediately.
    sampleRequest.current?.abort()
    setExample('idle')
    setSampleBusy(false)
    if (slot === 'A') {
      // A prechecked timeline is already usable on the first render. Never
      // apply the previous video's frame indices or mask to that first render.
      setFrameSelection(undefined)
      setTrimSection(false)
      setMask(undefined)
      setMaskEnabled(false)
      setView('preview')
      setClipA(file)
      setSourceFrames(timeline ? { file, timeline } : undefined)
      setMobileTab('effect')
    } else setClipB(file)
  }

  const def = useMemo(() => EFFECTS.find((e) => e.id === effect)!, [effect])
  const needsTwo = def.clips === 2
  const needsFrameTargets = effect === 'transition'
  const needsRepeat = effect === 'stutter'
  const isRandomized = RANDOMIZED.has(effect)
  const sourceInspection = sourceFrames?.file === clipA ? sourceFrames : undefined
  const frameTimeline = sourceInspection?.timeline
  // The source sample table can drive Section immediately. Rendering, masks
  // and export still wait for the decoded proxy's verified frame clock.
  const sectionTimeline = frameTimeline ?? sourceInspection?.sourceTimeline
  const sourceDimensions = sourceInfo ?? frameTimeline
  const sourceRatio = sourceDimensions && sourceDimensions.width > 0 && sourceDimensions.height > 0
    ? sourceDimensions.width / sourceDimensions.height : undefined
  const previewRatio = needsTwo ? 16 / 9 : sourceRatio
  const monitorRatio = ((view === 'output' || view === 'kept') && selectedTake?.info?.height)
    ? selectedTake.info.width / selectedTake.info.height : previewRatio ?? 16 / 9
  useEffect(() => {
    const monitor = monitorRef.current
    if (!monitor || typeof ResizeObserver === 'undefined') return
    // Use space left by a width-limited picture for its frame range. Short
    // monitors keep the range in the inspector and give that height to video.
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setRoomForTimeline(width >= 720 && height - width / monitorRatio >= 192)
    })
    observer.observe(monitor)
    return () => observer.disconnect()
  }, [monitorRatio])
  const dockSection = roomForTimeline && view === 'preview'
  const frameError = sourceInspection?.error
  // Never silently export the whole clip after an early edit if both
  // preparation paths failed to verify the selection.
  const stalled = !needsTwo && (sourceInspection?.stalled || (!!frameSelection && !!frameError))
  const readingFrames = !!clipA && !needsTwo && !frameTimeline && !frameError && !stalled
  const planOpening = !isDesktop && !import.meta.env.VITE_MOSH_SERVER && !!clipA && clipA.size >= 4 * 1024 * 1024
  const opening = useMemo(() => planOpening ? openingWindow(sourceInfo) : undefined, [planOpening, sourceInfo])
  const plan = useMemo(() => opening && clipA ? openingPlan(opening, () => setOpeningReady(clipA)) : undefined, [clipA, opening])
  const waitForMetadata = readingFrames && planOpening && metadata?.file !== clipA
  const waitForOpening = readingFrames && !!opening && openingStarted !== clipA
  const ready = clipA != null && !stalled && (needsTwo ? clipB != null : !readingFrames)
  const working = status === 'working'
  const saving = status === 'saving'
  const choosing = status === 'choosing'
  const exporting = working || saving || choosing
  const imports = useClipImport({
    A: clipA, B: clipB, transition: needsTwo,
    modal: startOpen || desktopOpen || maskOpen,
    busy: () => activityRef.current.exporting || updateInstallingNow(),
    commit: chooseSource,
  })
  const { replacement, finishReplacement, cancel: cancelImport } = imports
  const [replacementPhase, setReplacementPhase] = useState<Readout>({ message: 'Preparing clip' })
  const controlsDisabled = exporting || updates.installing || !!replacement
  const maskDisabled = !clipA || readingFrames || !!stalled || controlsDisabled

  const urlA = useMemo(() => (clipA ? URL.createObjectURL(clipA) : null), [clipA])
  const urlB = useMemo(() => (clipB ? URL.createObjectURL(clipB) : null), [clipB])
  useEffect(() => () => void (urlA && URL.revokeObjectURL(urlA)), [urlA])
  useEffect(() => () => void (urlB && URL.revokeObjectURL(urlB)), [urlB])
  useEffect(() => {
    const live = new Set([currentTake?.url, keptTake?.url, currentTake?.referenceUrl, keptTake?.referenceUrl].filter((url): url is string => !!url))
    for (const url of takeUrls.current) if (!live.has(url)) URL.revokeObjectURL(url)
    takeUrls.current = live
  }, [currentTake?.url, keptTake?.url, currentTake?.referenceUrl, keptTake?.referenceUrl])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      sampleRequest.current?.abort()
      for (const url of takeUrls.current) URL.revokeObjectURL(url)
      takeUrls.current.clear()
    }
  }, [])
  useEffect(() => {
    let cancelled = false
    setMetadata(undefined)
    setOpeningStarted(undefined)
    setOpeningReady(undefined)
    setView('preview')
    setPreviewLifecycle(undefined)
    setSourceFrames(value => value?.file === clipA ? value : undefined)
    setFrameSelection(undefined)
    setTrimSection(false)
    setMask(undefined)
    setMaskEnabled(false)
    setMaskOpen(false)
    // Metadata is an optional hint. A slow container probe must never block import.
    const timeout = clipA && planOpening ? setTimeout(() => {
      cancelled = true
      setMetadata({ file: clipA, info: null })
    }, 2500) : undefined
    if (clipA) void inspectMedia(clipA).then((info) => {
      clearTimeout(timeout)
      if (!cancelled) setMetadata({ file: clipA, info })
    })
    return () => { cancelled = true; clearTimeout(timeout) }
  }, [clipA, planOpening])

  const finishOpening = useCallback(() => {
    plan?.finish()
    if (clipA) setOpeningStarted(clipA)
  }, [clipA, plan])

  useEffect(() => {
    if (!opening || !waitForOpening) return
    // A missing media event on the optional opening must not gate the full clip.
    const timeout = setTimeout(finishOpening, 12_000)
    return () => clearTimeout(timeout)
  }, [opening, waitForOpening, finishOpening])

  useEffect(() => {
    // Inspect every web source here. Only an occupied slot needs the previous
    // clip kept in place until its replacement has been read successfully.
    const file = replacement?.file ?? clipA
    if (!file || (!replacement && (needsTwo || frameTimeline || waitForMetadata || stalled))) return
    const controller = new AbortController()
    const { signal } = controller
    const updatePhase = (phase: string, ratio?: number) => {
      if (signal.aborted) return
      const progress = ratio == null ? undefined : Math.floor(ratio * 1000) / 1000
      if (replacement) setReplacementPhase({ message: phase, progress })
      else setSourceFrames(current => current?.file === file && (current.timeline || (current.phase === phase && current.progress === progress))
        ? current : { file, phase, progress, sourceTimeline: current?.file === file ? current.sourceTimeline : undefined })
    }
    const onSourceTimeline = (sourceTimeline: FrameTimeline) => {
      if (signal.aborted || replacement) return
      setSourceFrames(current => current?.file === file && !current.timeline ? { ...current, sourceTimeline } : current)
    }
    const inspect = async () => {
      if (isDesktop && replacement) {
        updatePhase('Preparing clip')
        const { checkNativeSource } = await import('../mosh/tauriBackend')
        await checkNativeSource(file, signal)
        if (!signal.aborted) finishReplacement(replacement, {})
        return
      }
      const background = replacement ? file.size >= 4 * 1024 * 1024 : !!plan
      updatePhase('Preparing clip')
      const timeline = background ? await inspectInBackground(file, signal, updatePhase, replacement ? undefined : plan, onSourceTimeline)
        : await inspectSourceTimeline(file, signal, updatePhase)
      if (signal.aborted) return
      if (replacement) {
        const playable = timeline.timestamps.length >= 2 && timeline.endTime > 0 && timeline.width > 0 && timeline.height > 0
        finishReplacement(replacement, playable ? { timeline } : null)
      } else setSourceFrames({ file, timeline })
    }
    void inspect().catch((e: unknown) => {
      if (signal.aborted) return
      if (replacement) finishReplacement(replacement, null)
      else if ((e instanceof Error || e instanceof DOMException) && e.name === 'SourceStalledError') setSourceFrames({ file, stalled: true })
      else setSourceFrames({ file, error: e instanceof Error ? e.message : 'Could not read frame timestamps.' })
    })
    return () => controller.abort()
  }, [clipA, needsTwo, frameTimeline, replacement, finishReplacement, isDesktop, waitForMetadata, plan, stalled])
  const frameCount = sectionTimeline?.timestamps.length ?? 0
  const frameRange = useMemo(() => {
    // A fallback decoder can change the frame count. Preserve valid frame
    // indices and the user's choice of the clip end, never stale bounds.
    if (!frameSelection || frameSelection.range.in >= frameCount) return { in: 0, out: frameCount }
    const { range, throughEnd } = frameSelection
    return { ...range, out: throughEnd ? frameCount : Math.min(range.out, frameCount) }
  }, [frameSelection, frameCount])
  const hasSection = frameRange.in > 0 || frameRange.out < frameCount
  const activeFrameRange = !needsTwo && frameTimeline ? frameRange : undefined
  const trimToFrameRange = !!activeFrameRange && hasSection && trimSection
  const activeMask = !needsTwo && maskEnabled ? mask : undefined
  const inspectingSource = readingFrames && !!frameSelection
  const previewSeek = !needsTwo && sectionTimeline && frameSelection && frameSelection.range.in < frameCount
    ? (sectionTimeline.startTime ?? 0) + sectionTimeline.timestamps[frameSelection.seekOut ? frameRange.out - 1 : frameRange.in]
    : undefined
  const changeSection = (next: FrameInterval) => {
    if (!sectionTimeline) return
    // Seeking the original supersedes any in-flight opening. Release work
    // waiting on its playback without restarting the source worker.
    if (waitForOpening) finishOpening()
    setFrameSelection({ range: next, throughEnd: next.out === frameCount, seekOut: next.out !== frameRange.out && next.in === frameRange.in })
    if (!hasSection || (next.in === 0 && next.out === frameCount)) setTrimSection(false)
    setView('preview')
  }

  const sectionControl = !needsTwo && sectionTimeline && (
    <ClipSection docked={dockSection} timeline={sectionTimeline} value={frameRange} disabled={controlsDisabled}
      trim={hasSection && trimSection} onChange={changeSection} onTrimChange={checked => { setTrimSection(checked); setView('preview') }} />
  )

  const toggleDropI = () => setDropI((v) => (v && !dropP ? v : !v))
  const toggleDropP = () => setDropP((v) => (v && !dropI ? v : !v))

  const sizeWarning =
    (clipA && clipA.size > SOFT_SIZE_WARN) || (clipB && clipB.size > SOFT_SIZE_WARN)
  const showingExport = selectedTake && (view === 'output' || view === 'kept' || view === 'compare')
  const exportJob = useMemo(() => {
    if (!clipA || !ready) return null
    const inputs = needsTwo ? [clipA, clipB!] : [clipA]
    // The web take viewer compares finished takes directly. Only previews need
    // a separate Original. Keep the desktop export contract unchanged.
    const options: MoshOptions = { effect, intensity, compression, motionBlackBackground: activeMotionBlackBackground, seed, keepAudio, frameRange: activeFrameRange, trimToFrameRange, mask: activeMask, comparison: isDesktop, dropI, dropP, repeat }
    return { inputs, options, key: renderKey(inputs, options) }
  }, [clipA, clipB, ready, needsTwo, effect, intensity, compression, activeMotionBlackBackground, seed, keepAudio, activeFrameRange, trimToFrameRange, activeMask, isDesktop, dropI, dropP, repeat])
  const jobKey = exportJob?.key
  useEffect(() => { setView('preview') }, [jobKey])

  // A take tab exports the take on screen. A live preview exports its settings.
  const existingTake = showingExport ? selectedTake : [currentTake, keptTake].find(take => take?.renderKey === jobKey) ?? null
  const canExport = !!existingTake || (!!exportJob && license.mode !== 'expired')
  const exportLabel = isDesktop ? 'Export' : 'Download'
  let readout: Readout | undefined
  if (working) readout = { message: phase === 'done' ? 'Finishing export' : `Rendering export · ${phase}`, busy: true, progress }
  else if (choosing) readout = { message: 'Choose an export location' }
  else if (saving) readout = { message: 'Saving export', busy: true }
  else if (replacement) readout = { ...replacementPhase, busy: true, cancel: cancelImport }
  else if (stalled) readout = { message: frameError ? 'Could not prepare section' : 'Clip preparation stalled', retry: () => setSourceFrames(undefined) }
  else if (waitForOpening && opening) readout = { message: 'Rendering opening frames', busy: true }
  else if (readingFrames) readout = {
    message: opening && sourceInspection?.phase === 'Preparing clip' ? 'Preparing full clip' : sourceInspection?.phase ?? 'Preparing clip',
    busy: true, progress: sourceInspection?.progress,
  }
  else if (view === 'preview' && clipA && needsTwo && !clipB) readout = { message: 'Waiting for clip B' }
  else if (view === 'preview' && clipA && previewLifecycle?.status === 'working') {
    const { phase, progress } = previewLifecycle
    readout = { message: phase === 'preparing preview' || !phase ? 'Preparing preview' : `Preview · ${phase}`, busy: true, progress }
  } else if (view === 'preview' && clipA && previewLifecycle?.status === 'error') readout = { message: 'Preview unavailable' }
  else if (showingExport) readout = { message: resultSaved ? (isDesktop ? 'Export saved' : 'Download started') : 'Export ready' }
  else if (canExport) readout = { message: isDesktop ? 'Ready to export' : 'Ready to download' }
  const exportHint = existingTake || example === 'loading' || example === 'failed' ? undefined : !clipA ? 'load a clip to begin' : needsTwo && !clipB && view !== 'preview' ? 'load clip B to begin' : undefined

  async function exportResult() {
    if (!canExport || imports.active || activityRef.current.exporting || updateInstallingNow()) return
    flashGel(exportLightRef.current)
    activityRef.current.exporting = true
    setError(null)
    const nextId = takeNumber.current + 1
    const filename = existingTake?.filename ?? takeFilename(effect, nextId)
    let take = existingTake
    try {
      let path: string | null = null
      if (isDesktop) {
        setStatus('choosing')
        const { save } = await import('@tauri-apps/plugin-dialog')
        path = await save({ defaultPath: filename, filters: [{ name: 'Video', extensions: ['mp4'] }] })
        if (!mounted.current) return
        if (!path) { setStatus('idle'); return }
      }

      if (!take && exportJob) {
        setStatus('working')
        setProgress(0)
        setPhase('waiting for renderer')
        const recipe = snapshotRecipe(exportJob.options)
        const blob = await processMoshQueued(exportJob.inputs, recipe, (r, p) => {
          setProgress(r)
          setPhase(p.toLowerCase())
        })
        if (!mounted.current) return
        const reference = getRenderReference(blob)
        take = {
          id: nextId, renderKey: exportJob.key, url: URL.createObjectURL(blob),
          referenceUrl: reference ? URL.createObjectURL(reference) : undefined,
          recipe, sourceName: exportJob.inputs[0].name, filename, info: null, saved: false,
        }
        takeNumber.current = nextId
        setKeptTake(value => value ?? currentTake)
        setCurrentTake(take)
        activityRef.current.unsaved = true
        void inspectMedia(blob).then(info => {
          if (!mounted.current) return
          setCurrentTake(value => value?.id === nextId ? { ...value, info } : value)
          setKeptTake(value => value?.id === nextId ? { ...value, info } : value)
        })
        if (isDesktop) void getLicenseStatus().then(setLicense)
      }
      if (!take) return
      const id = take.id
      setView(id === keptTake?.id && id !== currentTake?.id ? 'kept' : 'output')
      if (isDesktop && path) {
        setStatus('saving')
        const bytes = new Uint8Array(await (await fetch(take.url)).arrayBuffer())
        const { invoke } = await import('@tauri-apps/api/core')
        await invoke('write_file', { path, data: bytes })
      } else {
        const link = document.createElement('a')
        link.href = take.url
        link.download = take.filename
        document.body.appendChild(link)
        try { link.click() } finally { link.remove() }
      }
      setCurrentTake(value => value?.id === id ? { ...value, saved: true } : value)
      setKeptTake(value => value?.id === id ? { ...value, saved: true } : value)
      setStatus('done')
    } catch (err) {
      console.error('[dmosh] export failed:', err)
      setError(err instanceof Error ? err.message : 'Could not export your clip. Try again.')
      setStatus('error')
    } finally {
      activityRef.current.exporting = false
    }
  }

  const vary = () => {
    setSeed(randomSeed())
    setView('preview')
  }

  const clearResult = useCallback(() => {
    if (activityRef.current.exporting || updateInstallingNow()) return
    const remainingCurrent = currentTake?.id === selectedTake?.id ? null : currentTake
    const remainingKept = keptTake?.id === selectedTake?.id ? null : keptTake
    setCurrentTake(remainingCurrent)
    setKeptTake(remainingKept)
    activityRef.current.unsaved = [remainingCurrent, remainingKept].some((take) => take && !take.saved)
    setStatus('idle')
    setProgress(0)
    setPhase('')
    setError(null)
    setView(remainingCurrent ? 'output' : remainingKept ? 'kept' : 'preview')
  }, [currentTake, keptTake, selectedTake, updateInstallingNow])

  const openFilePicker = useCallback(() => {
    if (activityRef.current.exporting || updateInstallingNow()) return
    sourcePickerRef.current?.click()
  }, [updateInstallingNow])

  // Latest action closures, read by the global shortcuts and native menu events.
  const actionsRef = useRef({ export: () => {}, open: () => {}, check: () => {} })
  actionsRef.current = {
    export: () => { if (!startOpen && !maskOpen && !desktopOpen) void exportResult() },
    open: () => { if (!maskOpen && !imports.active && !desktopOpen && !startOpen) openFilePicker() },
    check: updates.check,
  }

  // Keyboard shortcuts in the browser (desktop uses the native menu accelerators).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (replacement && e.key === 'Escape') {
        e.preventDefault()
        cancelImport()
        return
      }
      if (!(e.metaKey || e.ctrlKey)) return
      const k = e.key.toLowerCase()
      if (isDesktop && k !== 'enter') return // Native menus own Save and Open.
      if ((startOpen || maskOpen || desktopOpen || imports.active) && ['enter', 's', 'o'].includes(k)) {
        e.preventDefault()
        return
      }
      if (k === 'enter' || k === 's') {
        e.preventDefault()
        if (!e.repeat) actionsRef.current.export()
      } else if (k === 'o') {
        e.preventDefault()
        actionsRef.current.open()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isDesktop, startOpen, maskOpen, desktopOpen, imports.active, replacement, cancelImport])

  // Native menu events (desktop).
  useEffect(() => {
    if (!isDesktop) return
    let unlisten: (() => void) | undefined
    let cancelled = false
    void import('@tauri-apps/api/event').then(({ listen }) =>
      listen<string>('menu', (e) => {
        const a = actionsRef.current
        if (['export', 'save', 'mosh'].includes(e.payload)) a.export()
        else if (e.payload === 'open') a.open()
        else if (e.payload === 'check-updates') a.check()
        else if (e.payload === 'github') void openExternal(GITHUB_URL)
        else if (e.payload === 'sponsor') void openExternal(SPONSOR_URL)
      }).then((u) => {
        if (cancelled) u()
        else unlisten = u
      }),
    ).catch(() => { /* Native menu registration failure must not block the app. */ })
    return () => { cancelled = true; unlisten?.() }
  }, [isDesktop])

  // Desktop: route every external link through the system browser (the webview
  // swallows target=_blank), so the About modal, header, and buy links all work.
  useEffect(() => {
    if (!isDesktop) return
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement | null)?.closest('a')
      if (a && /^https?:/i.test(a.href)) {
        e.preventDefault()
        void openExternal(a.href)
      }
    }
    // Capture phase: fires before the modals' onClick stopPropagation, which
    // otherwise swallows the bubbling click before it reaches this listener.
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [isDesktop])

  const monitorWell = (
  <div className="editor-monitor-well relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-neutral-900">
    {clipA && urlA && <div className={view === 'preview' ? 'absolute inset-0' : 'hidden'} aria-hidden={view !== 'preview' || undefined}>
      <EffectPreview key={urlA} clipA={clipA} clipB={clipB} sourceUrl={urlA}
        effect={effect} intensity={intensity} compression={compression} motionBlackBackground={activeMotionBlackBackground}
        frameRange={activeFrameRange} mask={activeMask} repeat={repeat}
        dropI={dropI} dropP={dropP} seed={seed} trimToFrameRange={trimToFrameRange}
        sectionStart={frameTimeline ? (frameTimeline.startTime ?? 0) + (trimToFrameRange ? frameTimeline.timestamps[frameRange.in] : 0) : undefined}
        aspectRatio={previewRatio}
        seekTime={previewSeek} active={view === 'preview'}
        comparisonEnabled={comparisonEnabled} preparingSource={readingFrames} onLifecycleChange={setPreviewLifecycle}
        opening={needsTwo || inspectingSource || hasSection || activeMask || frameError ? undefined : opening}
        onOpeningSettled={finishOpening}
        enabled={!controlsDisabled && !maskOpen && !stalled && !inspectingSource && (!readingFrames || (!!opening && openingReady === clipA))} />
    </div>}
    {view === 'compare' && currentTake && keptTake && currentTake.id !== keptTake.id ? (
      <div className="h-full min-h-0 w-full p-3"><TakeComparison key={`${currentTake.id}:${keptTake.id}`} current={currentTake} kept={keptTake} /></div>
    ) : (view === 'output' || view === 'kept') && resultUrl ? (
      <TakePlayer key={resultUrl} url={resultUrl} label={view === 'kept' ? 'Kept take' : 'Exported take'} />
    ) : view === 'b' && urlB ? (
      <TakePlayer key={urlB} url={urlB} label="Clip B" startMuted />
    ) : !clipA && example === 'loading' ? (
      <p role="status" className="text-sm text-neutral-300">Loading transition clips…</p>
    ) : !clipA && example === 'failed' ? (
      <div className="px-4 text-center text-sm text-neutral-300">
        <p role="alert">Couldn’t load the transition clips.</p>
        <button type="button" onClick={() => setExample('loading')} className="min-h-11 underline underline-offset-4 hover:text-white">Retry example</button>
      </div>
    ) : !clipA ? (
      <div className="text-center text-xs text-neutral-500">
        <MoshSprite />
        <div className="mt-4 text-neutral-300">no clip loaded</div>
        <div className="text-[11px] text-neutral-500">{mobile ? 'choose a video below' : 'drop a video anywhere'}</div>
        {!isDesktop && <button type="button" onClick={() => setStartOpen(true)} className="mt-2 min-h-10 text-[11px] text-neutral-400 underline underline-offset-4 hover:text-neutral-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-400">Getting started</button>}
      </div>
    ) : null}
  </div>
  )
  const takeDetails = (
    <>
      {showingExport && (
        <details className="border-t border-neutral-800 bg-neutral-950 px-4 py-2 font-mono text-xs leading-relaxed text-neutral-400" aria-label="Export details">
          <summary className="cursor-pointer marker:text-neutral-600">
            <span>take {selectedTake.id} · {EFFECTS.find((item) => item.id === selectedTake.recipe.effect)?.name}</span>
            <span className="ml-4">{selectedTake.info ? describeMedia(selectedTake.info) : 'reading export details…'}</span>
          </summary>
          <p className="mt-2 break-words">{selectedTake.sourceName} · {selectedTake.recipe.trimToFrameRange ? 'trimmed export' : 'whole source'} · {describeTakeParameters(selectedTake.recipe)} · seed {selectedTake.recipe.seed}</p>
          <p className="mt-1">{isDesktop ? 'Takes stay in this window.' : 'Takes stay in this tab.'}</p>
        </details>
      )}
    </>
  )
  const readoutBar = (
  <div className="editor-readout flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-neutral-800 bg-neutral-950 px-3 py-1.5">
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex flex-wrap items-center gap-1 empty:hidden">
        {clipA && view !== 'preview' && <button type="button" onClick={() => setView('preview')} className="inline-flex items-center gap-1 py-1 text-xs text-neutral-300 hover:text-white"><ArrowLeft size={13} aria-hidden="true" />Back to preview</button>}
        {clipB && <Tab active={view === 'b'} onClick={() => setView('b')}>source B</Tab>}
        {currentTake && <Tab active={view === 'output'} onClick={() => setView('output')}>current · {currentTake.id}</Tab>}
        {keptTake && <Tab active={view === 'kept'} onClick={() => setView('kept')}>kept · {keptTake.id}</Tab>}
        {currentTake && keptTake && currentTake.id !== keptTake.id && <Tab active={view === 'compare'} onClick={() => setView('compare')}>compare</Tab>}
      </div>
      <ActivityReadout value={readout} />
    </div>

    <div className="flex flex-wrap items-center gap-2">
      {!isDesktop && readout?.busy && (
        <span className="text-[11px] text-neutral-400">
          Want native speeds?{' '}
          <a href={RELEASE_URL} target="_blank" rel="noopener noreferrer" className="text-neutral-200 underline decoration-neutral-600 underline-offset-2 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
            Try dmosh desktop <span aria-hidden="true">↗</span><span className="sr-only"> (opens in a new tab)</span>
          </a>
        </span>
      )}
      {error && (
        <span className="flex items-center gap-1.5 text-[11px] text-red-400"><AlertTriangle size={12} /> {error}</span>
      )}
      {selectedTake && (
        <>
          {currentTake && (
            <button type="button" disabled={controlsDisabled || keptTake?.id === currentTake.id} onClick={() => setKeptTake(currentTake)} title="Keep this take in this tab while trying another variation" className="border border-neutral-700 px-2.5 py-1.5 text-xs text-neutral-300 hover:border-neutral-500 disabled:opacity-40">{keptTake?.id === currentTake.id ? 'kept' : 'keep current'}</button>
          )}
          {isRandomized && (
            <button type="button" disabled={controlsDisabled} onClick={vary} className="flex items-center gap-1.5 rounded border border-neutral-700 px-2.5 py-1.5 text-[11px] text-neutral-300 hover:border-neutral-500">
              <Dices size={12} /> variation
            </button>
          )}
          <button type="button" disabled={controlsDisabled} onClick={clearResult} className="flex items-center gap-1.5 rounded border border-neutral-700 px-2.5 py-1.5 text-[11px] text-neutral-300 hover:border-neutral-500">
            <RotateCcw size={12} /> reset
          </button>
        </>
      )}
    </div>
  </div>
  )
  const parameterExtras = (
    <>
      {effect === 'motionExtraction' && (
        <CheckBoxRow checked={motionBlackBackground} disabled={controlsDisabled} onClick={() => {
          setMotionBlackBackground(value => !value)
          setView('preview')
        }}>Black background</CheckBoxRow>
      )}
      {needsRepeat && (
        <DetentedSlider label="Extra copies per hit" value={repeat} min={1} max={16} step={1} ticks={REPEAT_TICKS} valueText={`${repeat} extra`} ariaValueText={`${repeat} extra copies at each repeat`} description="Additional copies each time the interval hits a motion frame." disabled={controlsDisabled} onChange={setRepeat} />
      )}
      {needsFrameTargets && (
        <div>
          <Label>Strip frames</Label>
          <div className="mt-1.5 flex gap-1.5">
            <Chip active={dropI} disabled={controlsDisabled} onClick={toggleDropI}>I-frames</Chip>
            <Chip active={dropP} disabled={controlsDisabled} onClick={toggleDropP}>P-frames</Chip>
          </div>
        </div>
      )}
    </>
  )

  const toolFit = useUniformFit<HTMLDivElement>(`${effect}${codecOpen}`)
  const canShareFiles = useMemo(() => {
    try { return typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [new File([''], 'take.mp4', { type: 'video/mp4' })] }) } catch { return false }
  }, [])

  async function loadSample() {
    if (imports.active || sampleBusy || example === 'loading' || activityRef.current.exporting) return
    if (example === 'failed') {
      setExample('loading')
      return
    }
    const request = new AbortController()
    sampleRequest.current = request
    setSampleBusy(true)
    try {
      const response = await fetch('/examples/flower-source.mp4', { signal: request.signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const blob = await response.blob()
      if (mounted.current && !request.signal.aborted) {
        setExample('idle')
        setClipA(new File([blob], 'flower-source.mp4', { type: 'video/mp4' }))
        setMobileTab('effect')
      }
    } catch {
      if (mounted.current && !request.signal.aborted) setError('Could not load the sample clip. Check your connection and try again.')
    } finally {
      if (mounted.current && !request.signal.aborted) setSampleBusy(false)
    }
  }

  async function shareTake(take: Take) {
    try {
      const blob = await (await fetch(take.url)).blob()
      await navigator.share({ files: [new File([blob], take.filename, { type: 'video/mp4' })], title: take.filename })
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) setError('Sharing is unavailable here. Use Download instead.')
    }
  }

  if (mobile) {
    const disabledTabs = new Set<MobileTab>(!clipA ? ['tune', 'section'] : needsTwo || !sectionTimeline ? ['section'] : [])
    const tab: MobileTab = disabledTabs.has(mobileTab) ? 'clip' : mobileTab
    const rendering = working || saving
    const takeOnScreen = !rendering && showingExport ? selectedTake : null
    const panelSize = rendering || takeOnScreen || tab === 'clip' || tab === 'section' ? 'fit' : tab === 'effect' || tuneTall ? 'tall' : 'half'
    const settingText = getEffectSetting(effect, effectValues[effect])
    const exportKey = <ExportKey compact disabled={!canExport || controlsDisabled} busy={exporting}
      desktop={false} light={exportLightRef} onActivate={exportResult} label={working ? 'Rendering…' : `${exportLabel} MP4`} />
    const clipPanel = !clipA
      ? <EmptyClipPanel onSample={() => void loadSample()} sampleBusy={sampleBusy || example === 'loading'} links={{ about: '/about/', buy: '/buy/', transition: '/datamosh-transition/' }}
          picker={<VideoPickButton inputRef={sourcePickerRef} disabled={controlsDisabled} onFile={file => imports.pick('A', file)} />} />
      : <div className="m-pad space-y-3">
          <DropRow pickerRef={sourcePickerRef} file={clipA} label={needsTwo ? 'A' : 'clip'} onFile={file => imports.pick('A', file)} onClear={() => setClipA(null)} disabled={controlsDisabled} />
          {needsTwo && <DropRow file={clipB} label="B" onFile={file => imports.pick('B', file)} onClear={() => setClipB(null)} disabled={controlsDisabled} />}
          {sizeWarning && <p className="flex items-center gap-1.5 text-[11px] text-amber-600"><AlertTriangle size={11} /> large file — phone browsers prefer under 40&nbsp;MB</p>}
          {sourceInfo && <p className="font-mono text-xs leading-relaxed text-neutral-500">{describeMedia(sourceInfo)}</p>}
          <div className="flex min-h-11 items-center justify-between">
            <CheckRow checked={keepAudio} disabled={controlsDisabled} onClick={() => setKeepAudio((v) => !v)}>Keep audio</CheckRow>
            {isRandomized && <button type="button" disabled={controlsDisabled} onClick={vary} className="flex min-h-11 items-center gap-1.5 text-[12px] text-neutral-600 disabled:opacity-40"><Dices size={13} /> reroll</button>}
          </div>
          <p className="font-mono text-[11px] text-neutral-500">MP4 · H.264{keepAudio ? ' · AAC if present' : ''}</p>
        </div>
    const tunePanel = <div className="m-tune">
      <TuneHeader effect={effect} name={def.name} blurb={def.blurb} value={effectValues[effect]} blackBackground={motionBlackBackground}
        transitionExample={example === 'ready' && needsTwo && !!clipB} onChange={() => setMobileTab('effect')} />
      {needsTwo && !clipB && <div className="mb-3"><DropRow file={clipB} label="B" onFile={file => imports.pick('B', file)} onClear={() => setClipB(null)} disabled={controlsDisabled} /></div>}
      <div className="m-stack">
        <EffectControl effect={effect} value={effectValues[effect]} disabled={controlsDisabled} onChange={(value) => setEffectValues((current) => ({ ...current, [effect]: value }))} />
        {parameterExtras}
      </div>
      <div ref={toolFit} className="m-tools">
        {!needsTwo && <button type="button" aria-label="Mask effect" aria-pressed={mask ? maskEnabled : undefined} aria-haspopup={mask ? undefined : 'dialog'} aria-disabled={maskDisabled}
          onClick={() => {
            if (maskDisabled) return
            if (!mask) { setMaskOpen(true); return }
            setMaskEnabled(enabled => !enabled)
            setView('preview')
          }} className="m-tool gel-tool"><span className="gel-symbol gel-mask" aria-hidden="true" /></button>}
        <button type="button" aria-label="Comparison slider" aria-pressed={comparisonEnabled} disabled={controlsDisabled}
          onClick={() => { setComparisonEnabled(enabled => !enabled); setView('preview') }} className="m-tool gel-tool"><span className="gel-symbol gel-compare" aria-hidden="true" /></button>
        {usesCodecCompression(effect) && <button type="button" aria-expanded={codecOpen} onClick={() => setCodecOpen(open => !open)} className="m-tool-wide">
          <span data-fit>Codec compression</span><output>{compression}</output></button>}
      </div>
      {codecOpen && usesCodecCompression(effect) && <div className="mt-3">
        <DetentedSlider label="Codec compression" value={compression} min={CODEC_COMPRESSION.min} max={CODEC_COMPRESSION.max} step={1} ticks={COMPRESSION_TICKS}
          valueText={String(compression)} ariaValueText={`${compression}. 4 keeps more detail. 9 makes coarser blocks.`}
          description="Higher values make coarser blocks before the effect." disabled={controlsDisabled} onChange={setCompression} />
      </div>}
      {!needsTwo && mask && <div className="mt-3 flex min-h-11 items-center gap-4">
        <button type="button" disabled={controlsDisabled} onClick={() => setMaskOpen(true)} className="m-text-button">Edit effect area</button>
        <CheckBoxRow checked={Boolean(mask.invert)} disabled={controlsDisabled || !maskEnabled} onClick={() => {
          setMask(current => current ? { ...current, invert: !current.invert } : current)
          setView('preview')
        }}>Invert</CheckBoxRow>
      </div>}
    </div>
    const panel = rendering
      ? <RenderPanel take={takeNumber.current + 1} effectName={def.name} setting={settingText} progress={saving ? 1 : progress} phase={saving ? 'saving' : phase} />
      : takeOnScreen
        ? <TakePanel id={takeOnScreen.id} saved={takeOnScreen.saved} disabled={controlsDisabled}
            summary={`${EFFECTS.find((item) => item.id === takeOnScreen.recipe.effect)?.name ?? ''} · ${describeTakeParameters(takeOnScreen.recipe)}${takeOnScreen.info ? ` · ${formatTime(takeOnScreen.info.duration)}` : ''} · MP4`}
            onDownload={() => void exportResult()} onShare={canShareFiles ? () => void shareTake(takeOnScreen) : undefined}
            onCompare={currentTake && keptTake && currentTake.id !== keptTake.id ? () => setView('compare') : undefined}
            onKeep={currentTake && takeOnScreen.id === currentTake.id ? () => setKeptTake(currentTake) : undefined} kept={keptTake?.id === takeOnScreen.id}
            onReset={clearResult} onContinue={() => { setView('preview'); setMobileTab('tune') }} />
        : tab === 'clip' ? clipPanel
          : tab === 'effect' ? <FilmGrid effects={EFFECTS.map(e => ({ id: e.id, name: e.name, value: effectValues[e.id] }))} selected={effect} disabled={controlsDisabled}
              blackBackground={motionBlackBackground} onPick={id => { setEffect(id); setView('preview') }} />
            : tab === 'tune' ? tunePanel
              : <div className="m-pad m-section">{sectionControl}{frameError && <p role="status" className="mt-2 text-xs text-neutral-500">Section unavailable. {frameError}</p>}</div>
    return (
      <div style={{ ...accentVars, '--monitor-ratio': monitorRatio } as React.CSSProperties} className="editor-workspace m-editor">
        <MobileTopBar compare={comparisonEnabled} onCompare={() => { setComparisonEnabled(enabled => !enabled); setView('preview') }} onBrand={() => setStartOpen(true)}
          links={{ about: '/about/', buy: '/buy/', release: RELEASE_URL, releaseLabel: releaseVersion, github: GITHUB_URL }} />
        <main ref={monitorRef} className="m-stage">
          {monitorWell}
          <div className="editor-readout flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-neutral-800 bg-neutral-950 px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-1 empty:hidden">
              {clipA && view !== 'preview' && <button type="button" onClick={() => setView('preview')} className="inline-flex min-h-8 items-center gap-1 text-xs text-neutral-300"><ArrowLeft size={13} aria-hidden="true" />preview</button>}
              {clipB && <Tab active={view === 'b'} onClick={() => setView('b')}>source B</Tab>}
              {currentTake && <Tab active={view === 'output'} onClick={() => setView('output')}>take {currentTake.id}</Tab>}
              {keptTake && keptTake.id !== currentTake?.id && <Tab active={view === 'kept'} onClick={() => setView('kept')}>kept {keptTake.id}</Tab>}
            </div>
            <ActivityReadout value={rendering ? undefined : readout} />
            {error && <span className="flex items-center gap-1.5 text-[11px] text-red-400"><AlertTriangle size={12} /> {error}</span>}
          </div>
        </main>
        <section aria-label="Editor controls" className="m-panel" data-size={panelSize}>
          {panelSize !== 'fit' && tab === 'tune' && <button type="button" onClick={() => setTuneTall(tall => !tall)} aria-label={tuneTall ? 'Shrink controls' : 'Expand controls'} className="m-handle"><span /></button>}
          {(panelSize === 'fit' || tab !== 'tune') && <div className="h-3 flex-none" aria-hidden="true" />}
          <div className="m-panel-body">{panel}</div>
        </section>
        <MobileDock tab={tab} disabledTabs={disabledTabs} busy={rendering} exportKey={exportKey}
          onTab={next => { setMobileTab(next); if (showingExport) setView('preview') }} />
        {imports.ui}
        {startOpen && <StartModal onClose={closeStart} />}
        {maskOpen && clipA && <MaskEditor file={clipA} value={mask} onChange={value => { setMask(value); setMaskEnabled(!!value && (!mask || maskEnabled)) }} onClose={() => setMaskOpen(false)} />}
      </div>
    )
  }

  return (
    <div style={accentVars} className="flex h-dvh flex-col bg-neutral-50 text-neutral-800">
      <header className="site-header">
        <h1 className="site-identity">
          {isDesktop ? <span className="site-brand">dmosh</span> : (
            <button type="button" onClick={() => setStartOpen(true)} aria-label="Getting started with dmosh" title="Getting started" className="site-brand focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-700">
              dmosh
            </button>
          )}
          <span aria-hidden className="site-separator" />
          <span className="site-description">{isDesktop ? 'desktop datamosher' : 'free online datamosher'}</span>
        </h1>
        <nav aria-label="dmosh links" className="site-nav">
          {!isDesktop && (
            <>
              <a href="/about/" className="site-link">
                about
              </a>
              <a href="/buy/" className="site-link">
                <Download size={14} aria-hidden /> desktop build
              </a>
            </>
          )}
          {isDesktop && (
            <button
              type="button"
              onClick={() => setDesktopOpen(true)}
              title="About dmosh"
              className="site-link"
            >
              <Info size={14} /> about
            </button>
          )}
          {isDesktop && updates.state.enabled && <button type="button" onClick={updates.check} disabled={updates.installing} className="site-link disabled:opacity-40">{updates.state.phase === 'ready' ? 'update ready' : 'check for updates'}</button>}
          <a
            href={RELEASE_URL}
            target="_blank"
            rel="noreferrer"
            className="site-link"
          >
            {isDesktop ? 'installed' : 'release'} {releaseVersion}
          </a>
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noreferrer"
            aria-label="dmosh on GitHub"
            className="site-link site-source"
          >
            <Github size={14} />
          </a>
          <span className="site-tech">
            {isDesktop ? 'native ffmpeg · rust engine · mpeg4/avi' : 'ffmpeg.wasm · webcodecs · mpeg4/avi'}
          </span>
        </nav>
      </header>

      {isDesktop && <UpdateNotice state={updates.state} blockReason={updateBlockReason()} onCheck={updates.check} onInstall={updates.install} onDismiss={updates.dismiss} />}

      {!isDesktop && (
        <p className={`${clipA ? 'hidden md:block ' : ''}shrink-0 border-b border-neutral-200 bg-white px-4 py-2 text-base leading-snug text-neutral-500`}>
          dmosh is a free video datamosher. Create compressed-frame glitches, compare before and after, and export MP4 locally.{' '}
          <a href="/about/#how-to-datamosh" className="underline underline-offset-2 hover:text-neutral-800">How to datamosh a video</a> ·{' '}
          <a href="/datamosh-transition/" className="underline underline-offset-2 hover:text-neutral-800">Datamosh transition</a>
        </p>
      )}

      <div className={`editor-workspace${isDesktop ? '' : ' editor-workspace-web'}${clipA ? ' editor-has-source' : ''}`}>
        {/* controls */}
        <aside ref={sidebarRef} className="editor-inspector min-h-0 overflow-y-auto border-neutral-200 bg-white">
          <Section title="Source">
            <div className="space-y-2">
              <DropRow pickerRef={sourcePickerRef} file={clipA} label={needsTwo ? 'A' : 'clip'} onFile={file => imports.pick('A', file)} onClear={() => setClipA(null)} disabled={controlsDisabled} />
              {needsTwo && <DropRow file={clipB} label="B" onFile={file => imports.pick('B', file)} onClear={() => setClipB(null)} disabled={controlsDisabled} />}
            </div>
            {sizeWarning && (
              <p className="mt-2 flex items-center gap-1.5 text-[11px] text-amber-600">
                <AlertTriangle size={11} /> large file — browser moshing prefers under 40&nbsp;MB
              </p>
            )}
            {sourceInfo && <p className="mt-2 font-mono text-xs leading-relaxed text-neutral-500">{describeMedia(sourceInfo)}</p>}
            {!dockSection && sectionControl}
            {!needsTwo && frameError && <p role="status" className="mt-2 text-xs text-neutral-500">Section unavailable. {frameError}</p>}
          </Section>

          <Section title="Effect">
            <div role="toolbar" aria-label="Effects" aria-orientation="vertical" onKeyDown={moveEffectFocus} className="gel-effect-bank">
              {EFFECTS.map(e => (
                <button
                  key={e.id}
                  data-effect-demo={e.id}
                  type="button"
                  disabled={controlsDisabled}
                  aria-pressed={effect === e.id}
                  tabIndex={effect === e.id ? 0 : -1}
                  onClick={event => {
                    if (effect !== e.id) flashGel(event.currentTarget.parentElement?.querySelector<HTMLElement>('[aria-pressed="true"] .gel-lamp') ?? null, true)
                    setEffect(e.id)
                    setView('preview')
                  }}
                  className="gel-effect"
                >
                  <span className="gel-effect-cap">
                    <span className="gel-lamp" aria-hidden="true" />
                    <span className="flex-1">{e.name}</span>
                    {e.gpu && <span className="font-mono text-[9px] text-neutral-500">GPU</span>}
                  </span>
                </button>
              ))}
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-neutral-500">{def.blurb}</p>
          </Section>

          <Section title="Parameters">
            <div className="space-y-4">
              <EffectControl effect={effect} value={effectValues[effect]} disabled={controlsDisabled} onChange={(value) => setEffectValues((current) => ({ ...current, [effect]: value }))} />
              {parameterExtras}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  {!needsTwo && (
                    <ToolKey label="Mask effect" glyph="gel-mask" tip="Limit the effect to a drawn area or tracked subject."
                      pressed={mask ? maskEnabled : undefined} hasPopup={!mask} disabled={maskDisabled}
                      onClick={() => {
                        if (!mask) { setMaskOpen(true); return }
                        setMaskEnabled(enabled => !enabled)
                        setView('preview')
                      }}>
                      {mask && !maskEnabled && <span aria-hidden="true" className="pointer-events-none absolute h-px w-3 -rotate-45 bg-current" />}
                    </ToolKey>
                  )}
                  <ToolKey label="Comparison slider" glyph="gel-compare" pressed={comparisonEnabled} disabled={controlsDisabled}
                    tip={comparisonEnabled ? 'Show the effect preview only.' : 'Show the source and effect preview side by side.'}
                    onClick={() => { setComparisonEnabled(enabled => !enabled); setView('preview') }} />
                  {!needsTwo && mask && <button type="button" disabled={controlsDisabled} onClick={() => setMaskOpen(true)} className="px-1 py-2 text-xs text-neutral-600 underline underline-offset-2 disabled:opacity-40">Edit mask</button>}
                </div>
                {!needsTwo && mask && <CheckBoxRow checked={Boolean(mask.invert)} disabled={controlsDisabled || !maskEnabled} onClick={() => {
                  setMask(current => current ? { ...current, invert: !current.invert } : current)
                  setView('preview')
                }}>Invert mask</CheckBoxRow>}
              </div>
              {usesCodecCompression(effect) && (
                <details className="border-t border-neutral-200 pt-3">
                  <summary className="cursor-pointer text-sm text-neutral-600">Codec compression <span className="ml-2 font-mono text-neutral-800">{compression}</span></summary>
                  <div className="mt-3">
                    <DetentedSlider label="Codec compression" value={compression} min={CODEC_COMPRESSION.min} max={CODEC_COMPRESSION.max} step={1} ticks={COMPRESSION_TICKS}
                      valueText={String(compression)} ariaValueText={`${compression}. 4 keeps more detail. 9 makes coarser blocks.`}
                      description="Higher values make coarser blocks before the effect. Preview uses P-frame duplication."
                      demo="compression" disabled={controlsDisabled} onChange={setCompression} />
                  </div>
                </details>
              )}
            </div>
          </Section>

          <Section title="Output">
            <div className="flex items-center justify-between">
              <CheckRow checked={keepAudio} disabled={controlsDisabled} onClick={() => setKeepAudio((v) => !v)}>Keep audio</CheckRow>
              {isRandomized && (
                <button type="button" disabled={controlsDisabled} onClick={vary} className="flex items-center gap-1.5 text-[11px] text-neutral-500 hover:text-neutral-800 disabled:opacity-40">
                  <Dices size={12} /> reroll
                </button>
              )}
            </div>
            <p className="mt-2 font-mono text-[11px] text-neutral-500">MP4 · H.264{keepAudio ? ' · AAC if present' : ''}</p>
            {keepAudio && hasSection && !needsTwo && <p className="mt-1 text-xs leading-relaxed text-neutral-500">Repeated frames can add silence. Clean footage stays in sync.</p>}
          </Section>

          <div className={`p-3 ${license.mode !== 'expired' ? 'editor-render-action' : ''}`}>
            {license.mode === 'expired' ? (
              <div className="space-y-2">
                <p className="text-[12px] text-neutral-700">Trial finished. Enter a license key to render more clips.</p>
                <input
                  type="text"
                  value={licenseKey}
                  placeholder="license key"
                  onChange={(e) => setLicenseKey(e.target.value)}
                  className="w-full rounded border border-neutral-300 px-2 py-1.5 font-mono text-[11px] outline-none focus:border-neutral-500"
                />
                {activateError && <p className="text-[11px] text-red-500">{activateError}</p>}
                <button
                  type="button"
                  disabled={!licenseKey.trim()}
                  onClick={async () => {
                    setActivateError(null)
                    try {
                      setLicense(await activateLicense(licenseKey.trim()))
                    } catch (e) {
                      setActivateError(e instanceof Error ? e.message : 'activation failed')
                    }
                  }}
                  style={licenseKey.trim() ? { background: 'var(--accent)' } : undefined}
                  className="w-full rounded-md py-2 text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:bg-neutral-200 disabled:text-neutral-400"
                >
                  Activate
                </button>
                <a href={BUY_URL} className="block text-center text-[10px] text-neutral-400 hover:text-neutral-600">
                  buy a license
                </a>
              </div>
            ) : null}
            {(license.mode !== 'expired' || existingTake) && (
              <>
                <ExportKey disabled={!canExport || controlsDisabled} busy={exporting}
                  desktop={isDesktop} light={exportLightRef} onActivate={exportResult}
                  label={working ? 'Rendering…' : saving ? 'Saving…' : choosing ? 'Choose location…' : exportLabel} />
                {exportHint && <p className="mt-2 text-center text-[11px] text-neutral-500">{exportHint}</p>}
                {license.mode === 'trial' && (
                  <p className="mt-2 text-center text-[10px] text-neutral-400">
                    trial · {license.remaining} render{license.remaining === 1 ? '' : 's'} left
                  </p>
                )}
              </>
            )}
          </div>
        </aside>

        {/* viewport */}
        <main ref={monitorRef} className="editor-monitor" style={{ '--monitor-ratio': monitorRatio } as React.CSSProperties}>
          {monitorWell}
          {takeDetails}
          {readoutBar}
          {dockSection && sectionControl}
        </main>
      </div>

      {imports.ui}
      {desktopOpen && <AboutModal version={releaseVersion} onClose={() => setDesktopOpen(false)} />}
      {startOpen && <StartModal onClose={closeStart} />}
      {maskOpen && clipA && <MaskEditor file={clipA} value={mask} onChange={value => { setMask(value); setMaskEnabled(!!value && (!mask || maskEnabled)) }} onClose={() => setMaskOpen(false)} />}
      <EffectDemo containerRef={sidebarRef} effectValues={effectValues} compression={compression} motionBlackBackground={motionBlackBackground} disabled={mobile || controlsDisabled || imports.active || startOpen || maskOpen || desktopOpen} />
    </div>
  )
}

function getEffectSetting(effect: MoshEffect, value: number) {
  return effectValueText(effect, value)
}

/* ---------- primitives ---------- */

function AboutModal({ version, onClose }: { version: string; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="w-full max-w-sm rounded-lg border border-neutral-200 bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-mono text-sm font-semibold text-neutral-900">
              dmosh <span className="text-neutral-400">{version}</span>
            </h2>
            <p className="mt-1 text-[12px] leading-relaxed text-neutral-500">
              A datamosher you own. Open source (MIT) — this native build runs your machine's ffmpeg.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="shrink-0 text-neutral-400 hover:text-neutral-700">
            <X size={16} />
          </button>
        </div>
        <div className="mt-4 grid gap-2">
          <a href={SPONSOR_URL} target="_blank" rel="noreferrer" className="flex items-center gap-2 rounded-md border border-neutral-200 px-3 py-2.5 text-[13px] text-neutral-800 transition-colors hover:border-neutral-300">
            <Heart size={14} style={{ color: 'var(--accent)' }} /> Sponsor dmosh on GitHub
          </a>
          <a href={GITHUB_URL} target="_blank" rel="noreferrer" className="flex items-center gap-2 rounded-md border border-neutral-200 px-3 py-2.5 text-[13px] text-neutral-800 transition-colors hover:border-neutral-300">
            <Github size={14} /> Source on GitHub
          </a>
          <a href={ABOUT_URL} className="flex items-center gap-2 rounded-md border border-neutral-200 px-3 py-2.5 text-[13px] text-neutral-800 transition-colors hover:border-neutral-300">
            <Info size={14} /> About datamoshing with dmosh
          </a>
        </div>
        <p className="mt-3 text-center text-[10px] text-neutral-400">built by hand · funded by you</p>
      </div>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-b border-neutral-200 p-3">
      <div className="mb-2.5 flex items-center gap-2">
        <h2 className="text-[13px] font-medium text-neutral-800">{title}</h2>
        <span className="h-px flex-1 bg-neutral-200" />
      </div>
      {children}
    </section>
  )
}

function Label({ children }: { children: React.ReactNode }) {
  return <span className="text-[11px] text-neutral-500">{children}</span>
}



/** A square latching key from the gel control set. Its help is a tooltip on
 * hover or keyboard focus, which also explains the key while it's unavailable;
 * it stays focusable then and ignores presses. */
function ToolKey({ label, glyph, tip, pressed, hasPopup, disabled, onClick, children }: {
  label: string; glyph: string; tip: string; pressed?: boolean; hasPopup?: boolean
  disabled?: boolean; onClick: () => void; children?: React.ReactNode
}) {
  const tipId = useId()
  return (
    <div className="group/tool relative">
      <button type="button" aria-label={label} aria-describedby={tipId} aria-pressed={pressed}
        aria-haspopup={hasPopup ? 'dialog' : undefined} aria-disabled={Boolean(disabled)}
        onClick={() => { if (!disabled) onClick() }} className="gel-tool gel-key peer">
        <span className="gel-key-cap">
          <span className={`gel-symbol ${glyph}`} aria-hidden="true" />
          {children}
        </span>
      </button>
      <span id={tipId} role="tooltip" className="invisible pointer-events-none absolute left-0 top-full z-10 mt-2 w-48 border border-neutral-300 bg-white px-2 py-1 text-[11px] leading-tight text-neutral-700 shadow-sm group-hover/tool:visible peer-focus-visible:visible">
        {tip}
      </span>
    </div>
  )
}

function Chip({ active, disabled, onClick, children }: { active: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button" aria-pressed={active} disabled={disabled} onClick={onClick}
      style={active ? { borderColor: 'var(--accent)', color: 'var(--accent-soft)' } : undefined}
      className={['gel-chip rounded border px-2 py-1 text-[11px] disabled:opacity-40', active ? 'bg-neutral-50' : 'border-neutral-300 text-neutral-500 hover:border-neutral-400'].join(' ')}
    >
      {children}
    </button>
  )
}

function CheckBoxRow({ checked, disabled, onClick, children }: { checked: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return <label className={`relative flex cursor-pointer items-center gap-2 text-[12px] text-neutral-700 ${disabled ? 'cursor-default opacity-40' : ''}`}>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={onClick} className="peer sr-only" />
    <span aria-hidden="true" className="gel-check peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-neutral-600" />
    {children}
  </label>
}

function CheckRow({ checked, disabled, onClick, children }: { checked: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={checked} disabled={disabled} onClick={onClick} className="flex items-center gap-2 text-[12px] text-neutral-700 disabled:opacity-40">
      <span aria-hidden="true" className="gel-check" />
      {children}
    </button>
  )
}

function Tab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={['rounded px-2.5 py-1 text-[11px] transition-colors', active ? 'bg-neutral-800 text-white' : 'text-neutral-500 hover:text-neutral-300'].join(' ')}>
      {children}
    </button>
  )
}

function DropRow({ file, label, onFile, onClear, disabled, pickerRef }: { file: File | null; label: string; onFile: (f: File) => void; onClear: () => void; disabled?: boolean; pickerRef?: React.Ref<HTMLInputElement> }) {
  const inputId = useId()
  return (
    <div>
      <div data-clip-slot={label === 'B' ? 'B' : 'A'} className="relative focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-neutral-600">
        <input ref={pickerRef} id={inputId} type="file" accept={videoAccept} aria-label={label === 'clip' ? 'Browse video' : `Browse clip ${label}`} disabled={disabled}
          className={file ? 'sr-only' : 'absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed'}
          onChange={event => {
            const picked = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (picked && !disabled) onFile(picked)
          }} />
        {file ? <div className="flex items-center gap-2 rounded-md border border-neutral-200 bg-neutral-50 px-2.5 py-2">
        <span className="font-mono text-[10px] text-neutral-400">{label}</span>
        <label htmlFor={inputId} className="min-w-0 flex-1 cursor-pointer" title="Choose a different video">
          <p className="truncate text-[12px] text-neutral-800">{file.name}</p>
          <p className="font-mono text-[10px] text-neutral-400">{prettySize(file.size)}</p>
        </label>
        {!disabled && (
          <button type="button" onClick={onClear} aria-label={`Remove ${label}`} className="text-neutral-400 hover:text-neutral-700">
            <X size={13} />
          </button>
        )}
        </div> : <div aria-hidden="true"
          className={['flex w-full items-center gap-2 rounded-md border border-dashed px-2.5 py-3 text-left text-[12px] transition-colors', disabled ? 'opacity-40' : '', 'border-neutral-300 text-neutral-500 hover:border-neutral-400'].join(' ')}>
          <span className="font-mono text-[10px] text-neutral-400">{label}</span>
          <span className="text-neutral-500">drop a video or browse</span>
        </div>}
      </div>
    </div>
  )
}
