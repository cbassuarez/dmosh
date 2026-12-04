import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Download, RotateCcw, Dices, AlertTriangle, X, Github, Info, Heart, Scan } from 'lucide-react'
import { type MoshEffect } from '../mosh/datamosh'
import { CODEC_COMPRESSION, usesCodecCompression } from '../mosh/codecCompression'
import type { EffectMask, FrameInterval } from '../mosh/selection'
import type { FrameTimeline } from '../mosh/frameTimeline'
import { inspectSourceTimeline } from '../mosh/sourceFrames'
import { getRenderReference } from '../mosh/renderArtifacts'
import MaskEditor from './MaskEditor'
import EffectPreview from './EffectPreview'
import EffectControl from './EffectControl'
import EffectDemo from './EffectDemo'
import DetentedSlider from './DetentedSlider'
import { DEFAULT_EFFECT_VALUES, toIntensity } from './effectControls'
import ClipSection from './ClipSection'
import TakeComparison from './TakeComparison'
import { describeMedia, inspectMedia, type MediaInfo } from './mediaInfo'
import { describeTakeParameters, snapshotRecipe, takeFilename, type Take } from './takes'
import StartModal from './StartModal'
import { processMoshQueued } from '../mosh/processQueue'
import { getLicenseStatus, activateLicense, type LicenseStatus } from '../mosh/license'
import { useLatestRelease } from './useLatestRelease'
import { useDesktopUpdates } from './useDesktopUpdates'
import UpdateNotice from './UpdateNotice'

type Status = 'idle' | 'working' | 'done' | 'error'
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

// A fresh accent hue each load — distinct identity per session, legible on white.
function randomAccent(): { base: string; soft: string } {
  const h = Math.floor(Math.random() * 360)
  return { base: `hsl(${h} 64% 45%)`, soft: `hsl(${h} 66% 38%)` }
}

export default function MoshApp() {
  const isDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  const releaseVersion = useLatestRelease()
  const accent = useMemo(randomAccent, [])
  const accentVars = { '--accent': accent.base, '--accent-soft': accent.soft } as React.CSSProperties

  const [effect, setEffect] = useState<MoshEffect>('bloom')
  const [effectValues, setEffectValues] = useState(() => ({ ...DEFAULT_EFFECT_VALUES }))
  const intensity = toIntensity(effect, effectValues[effect]) ?? 0.7
  const [compression, setCompression] = useState<number>(CODEC_COMPRESSION.default)
  const [motionBlackBackground, setMotionBlackBackground] = useState(false)
  const activeMotionBlackBackground = effect === 'motionExtraction' ? motionBlackBackground : undefined
  const [frameSelection, setFrameSelection] = useState<FrameInterval>()
  const [trimSection, setTrimSection] = useState(false)
  const [sourceFrames, setSourceFrames] = useState<{ file: File; timeline?: FrameTimeline; error?: string }>()
  const [mask, setMask] = useState<EffectMask>()
  const [maskEnabled, setMaskEnabled] = useState(false)
  const [maskOpen, setMaskOpen] = useState(false)
  const [previewSeek, setPreviewSeek] = useState<number>()
  const [seed, setSeed] = useState(0x6d6f7368)
  const [keepAudio, setKeepAudio] = useState(true)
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
  const currentTakeRef = useRef<Take | null>(null)
  currentTakeRef.current = currentTake
  const [keptTake, setKeptTake] = useState<Take | null>(null)
  const [view, setView] = useState<View>('preview')
  const [sourceInfo, setSourceInfo] = useState<MediaInfo | null>(null)
  const takeNumber = useRef(0)
  const takeUrls = useRef(new Set<string>())
  const mounted = useRef(true)
  const selectedTake = view === 'kept' ? keptTake : currentTake
  const resultUrl = selectedTake?.url ?? null
  const resultSaved = selectedTake?.saved ?? false
  const [saving, setSaving] = useState(false)
  const activityRef = useRef({ working: false, saving: false, unsaved: false })
  activityRef.current.unsaved = [currentTake, keptTake].some((take) => take && !take.saved)
  const updateBlockReason = () => {
    if (activityRef.current.working) return 'Wait for the current mosh to finish.'
    if (activityRef.current.saving) return 'Wait for your result to finish saving.'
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
    if (isDesktop) return false
    try {
      return localStorage.getItem(STARTED_KEY) !== '1'
    } catch {
      return true
    }
  })
  const sourcePickerRef = useRef<HTMLInputElement>(null)
  const sidebarRef = useRef<HTMLElement>(null)

  const closeStart = useCallback(() => {
    try { localStorage.setItem(STARTED_KEY, '1') } catch { /* Storage may be disabled. */ }
    setStartOpen(false)
    requestAnimationFrame(() => sourcePickerRef.current?.focus())
  }, [])

  useEffect(() => {
    void getLicenseStatus().then(setLicense)
  }, [])

  const def = useMemo(() => EFFECTS.find((e) => e.id === effect)!, [effect])
  const needsTwo = def.clips === 2
  const needsFrameTargets = effect === 'transition'
  const needsRepeat = effect === 'stutter'
  const isRandomized = RANDOMIZED.has(effect)
  const frameTimeline = sourceFrames?.file === clipA ? sourceFrames?.timeline : undefined
  const frameError = sourceFrames?.file === clipA ? sourceFrames?.error : undefined
  const readingFrames = !!clipA && !needsTwo && !frameTimeline && !frameError
  const ready = clipA != null && (needsTwo ? clipB != null : !readingFrames)
  const working = status === 'working'
  const controlsDisabled = working || saving || updates.installing
  const maskDisabled = !clipA || readingFrames || controlsDisabled
  const maskHelpId = useId()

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
      for (const url of takeUrls.current) URL.revokeObjectURL(url)
      takeUrls.current.clear()
    }
  }, [])
  useEffect(() => {
    let cancelled = false
    setSourceInfo(null)
    setView('preview')
    setPreviewSeek(undefined)
    setSourceFrames(undefined)
    setFrameSelection(undefined)
    setTrimSection(false)
    setMask(undefined)
    setMaskEnabled(false)
    setMaskOpen(false)
    if (clipA) void inspectMedia(clipA).then((info) => {
      if (!cancelled) setSourceInfo(info)
    })
    return () => { cancelled = true }
  }, [clipA])

  useEffect(() => {
    if (!clipA || needsTwo) return
    const controller = new AbortController()
    void inspectSourceTimeline(clipA, controller.signal).then(timeline => {
      if (!controller.signal.aborted) setSourceFrames({ file: clipA, timeline })
    }).catch((e: unknown) => {
      if (!controller.signal.aborted) setSourceFrames({ file: clipA, error: e instanceof Error ? e.message : 'Could not read frame timestamps.' })
    })
    return () => controller.abort()
  }, [clipA, needsTwo])
  const frameCount = frameTimeline?.timestamps.length ?? 0
  const frameRange = useMemo(() => frameSelection ?? { in: 0, out: frameCount }, [frameSelection, frameCount])
  const hasSection = frameRange.in > 0 || frameRange.out < frameCount
  const activeFrameRange = !needsTwo && frameTimeline ? frameRange : undefined
  const trimToFrameRange = !!activeFrameRange && hasSection && trimSection
  const activeMask = !needsTwo && maskEnabled ? mask : undefined
  const changeSection = (next: FrameInterval) => {
    if (!frameTimeline) return
    setFrameSelection(next)
    if (next.in === 0 && next.out === frameCount) setTrimSection(false)
    const seekFrame = next.out !== frameRange.out && next.in === frameRange.in ? next.out - 1 : next.in
    setPreviewSeek((frameTimeline.startTime ?? 0) + frameTimeline.timestamps[seekFrame])
    setView('preview')
  }

  const toggleDropI = () => setDropI((v) => (v && !dropP ? v : !v))
  const toggleDropP = () => setDropP((v) => (v && !dropI ? v : !v))

  const sizeWarning =
    (clipA && clipA.size > SOFT_SIZE_WARN) || (clipB && clipB.size > SOFT_SIZE_WARN)

  const run = useCallback(
    async (runSeed: number) => {
      if (!clipA || !ready || activityRef.current.working || activityRef.current.saving || updateInstallingNow()) return
      activityRef.current.working = true
      setStatus('working')
      setError(null)
      setProgress(0)
      setPhase('warming up')
      try {
        const inputs = needsTwo ? [clipA, clipB!] : [clipA]
        const recipe = snapshotRecipe({ effect, intensity, compression, motionBlackBackground: activeMotionBlackBackground, seed: runSeed, keepAudio, frameRange: activeFrameRange, trimToFrameRange, mask: activeMask, comparison: true, dropI, dropP, repeat })
        const blob = await processMoshQueued(
          inputs,
          recipe,
          (r, p) => {
            setProgress(r)
            setPhase(p.toLowerCase())
          },
        )
        if (!mounted.current) return
        const id = ++takeNumber.current
        const reference = getRenderReference(blob)
        const take: Take = { id, url: URL.createObjectURL(blob), referenceUrl: reference ? URL.createObjectURL(reference) : undefined, recipe, sourceName: clipA.name, filename: takeFilename(effect, id), info: null, saved: false }
        const previousTake = currentTakeRef.current
        setKeptTake((value) => value ?? previousTake)
        setCurrentTake(take)
        void inspectMedia(blob).then((info) => {
          if (!mounted.current) return
          setCurrentTake((value) => value?.id === id ? { ...value, info } : value)
          setKeptTake((value) => value?.id === id ? { ...value, info } : value)
        })
        activityRef.current.unsaved = true
        setStatus('done')
        void getLicenseStatus().then(setLicense) // trial count may have ticked
        setView('output')
      } catch (err) {
        console.error('[dmosh] mosh failed:', err)
        setError(err instanceof Error ? err.message : 'something broke mid-mosh')
        setStatus('error')
      } finally {
        activityRef.current.working = false
      }
    },
    [clipA, clipB, needsTwo, ready, effect, intensity, compression, activeMotionBlackBackground, keepAudio, activeFrameRange, trimToFrameRange, activeMask, dropI, dropP, repeat, updateInstallingNow],
  )

  const vary = useCallback(() => {
    const next = isRandomized ? randomSeed() : seed
    setSeed(next)
    void run(next)
  }, [isRandomized, seed, run])

  // Desktop: write the result to a path the user chooses (native Save dialog).
  const saveResult = useCallback(async () => {
    if (!selectedTake || activityRef.current.saving || activityRef.current.working || updateInstallingNow()) return
    const take = selectedTake
    activityRef.current.saving = true
    setSaving(true)
    try {
      const { save } = await import('@tauri-apps/plugin-dialog')
      const path = await save({
        defaultPath: take.filename,
        filters: [{ name: 'Video', extensions: ['mp4'] }],
      })
      if (!path) return
      const bytes = new Uint8Array(await (await fetch(take.url)).arrayBuffer())
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('write_file', { path, data: bytes })
      setCurrentTake((value) => value?.id === take.id ? { ...value, saved: true } : value)
      setKeptTake((value) => value?.id === take.id ? { ...value, saved: true } : value)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save your result. Try again.')
    } finally {
      activityRef.current.saving = false
      setSaving(false)
    }
  }, [selectedTake, updateInstallingNow])

  const clearResult = useCallback(() => {
    if (activityRef.current.saving || activityRef.current.working || updateInstallingNow()) return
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
    if (activityRef.current.working || activityRef.current.saving || updateInstallingNow()) return
    sourcePickerRef.current?.click()
  }, [updateInstallingNow])

  const downloadResult = useCallback(() => {
    if (!selectedTake) return
    const a = document.createElement('a')
    a.href = selectedTake.url
    a.download = selectedTake.filename
    document.body.appendChild(a)
    a.click()
    a.remove()
  }, [selectedTake])

  // Latest action closures, read by the global shortcuts and native menu events.
  const actionsRef = useRef({ mosh: () => {}, save: () => {}, open: () => {}, check: () => {} })
  actionsRef.current = {
    mosh: () => {
      if (ready && !working && !maskOpen) void run(seed)
    },
    save: () => {
      if (resultUrl && !working && !maskOpen) void (isDesktop ? saveResult() : downloadResult())
    },
    open: () => { if (!maskOpen) openFilePicker() },
    check: updates.check,
  }

  // Keyboard shortcuts in the browser (desktop uses the native menu accelerators).
  useEffect(() => {
    if (isDesktop) return
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return
      const k = e.key.toLowerCase()
      if ((startOpen || maskOpen) && ['enter', 's', 'o'].includes(k)) {
        e.preventDefault()
        return
      }
      if (k === 'enter') {
        e.preventDefault()
        actionsRef.current.mosh()
      } else if (k === 's') {
        e.preventDefault()
        actionsRef.current.save()
      } else if (k === 'o') {
        e.preventDefault()
        actionsRef.current.open()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isDesktop, startOpen, maskOpen])

  // Native menu events (desktop).
  useEffect(() => {
    if (!isDesktop) return
    let unlisten: (() => void) | undefined
    let cancelled = false
    void import('@tauri-apps/api/event').then(({ listen }) =>
      listen<string>('menu', (e) => {
        const a = actionsRef.current
        if (e.payload === 'mosh') a.mosh()
        else if (e.payload === 'save') a.save()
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

  return (
    <div style={accentVars} className="flex h-screen flex-col bg-neutral-50 text-neutral-800">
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
        <p className="shrink-0 border-b border-neutral-200 bg-white px-4 py-2 text-base leading-snug text-neutral-500">
          dmosh is a free video datamosher. Create compressed-frame glitches, compare before and after, and export MP4 locally.{' '}
          <a href="/about/#how-to-datamosh" className="underline underline-offset-2 hover:text-neutral-800">How to datamosh a video</a>.
        </p>
      )}

      <div className={isDesktop
        ? 'grid min-h-0 flex-1 grid-cols-[280px_minmax(0,1fr)] md:grid-cols-[340px_minmax(0,1fr)]'
        : 'flex min-h-0 flex-1 flex-col md:grid md:grid-cols-[340px_1fr]'}>
        {/* controls */}
        <aside ref={sidebarRef} className={`min-h-0 overflow-y-auto border-neutral-200 bg-white ${isDesktop ? 'border-r' : 'max-h-[40dvh] border-b md:max-h-none md:border-b-0 md:border-r'}`}>
          <Section title="Source">
            <div className="space-y-2">
              <DropRow pickerRef={sourcePickerRef} file={clipA} label={needsTwo ? 'A' : 'clip'} onFile={(file) => { if (!updateInstallingNow() && !activityRef.current.working && !activityRef.current.saving) setClipA(file) }} onClear={() => setClipA(null)} disabled={controlsDisabled} />
              {needsTwo && <DropRow file={clipB} label="B" onFile={(file) => { if (!updateInstallingNow() && !activityRef.current.working && !activityRef.current.saving) setClipB(file) }} onClear={() => setClipB(null)} disabled={controlsDisabled} />}
            </div>
            {sizeWarning && (
              <p className="mt-2 flex items-center gap-1.5 text-[11px] text-amber-600">
                <AlertTriangle size={11} /> large file — browser moshing prefers under 40&nbsp;MB
              </p>
            )}
            {sourceInfo && <p className="mt-2 font-mono text-xs leading-relaxed text-neutral-500">{describeMedia(sourceInfo)}</p>}
            {!needsTwo && frameTimeline && (
              <ClipSection timeline={frameTimeline} value={frameRange} disabled={controlsDisabled} trim={trimToFrameRange} onChange={changeSection} onTrimChange={checked => { setTrimSection(checked); setView('preview') }} />
            )}
            {readingFrames && <p role="status" className="mt-2 text-xs text-neutral-500">Reading source frame timestamps…</p>}
            {!needsTwo && frameError && <p role="status" className="mt-2 text-xs text-neutral-500">Section unavailable. {frameError}</p>}
          </Section>

          <Section title="Effect">
            <div className="overflow-hidden rounded-md border border-neutral-200">
              {EFFECTS.map((e, i) => (
                <button
                  key={e.id}
                  data-effect-demo={e.id}
                  type="button"
                  disabled={controlsDisabled}
                  onClick={() => { setEffect(e.id); setView('preview') }}
                  className={[
                    'flex w-full items-center gap-2.5 px-2.5 py-1.5 text-left text-[13px] transition-colors disabled:opacity-40',
                    i > 0 ? 'border-t border-neutral-100' : '',
                    effect === e.id ? 'bg-neutral-100 text-neutral-900' : 'text-neutral-600 hover:bg-neutral-50',
                  ].join(' ')}
                >
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: effect === e.id ? 'var(--accent)' : '#d4d4d4' }} />
                  <span className="flex-1">{e.name}</span>
                  {e.gpu && <span className="font-mono text-[9px] text-neutral-400">GPU</span>}
                </button>
              ))}
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-neutral-500">{def.blurb}</p>
          </Section>

          <Section title="Parameters">
            <div className="space-y-4">
              <EffectControl effect={effect} value={effectValues[effect]} disabled={controlsDisabled} onChange={(value) => setEffectValues((current) => ({ ...current, [effect]: value }))} />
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
              {!needsTwo && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="group/mask relative">
                      <button type="button" aria-label="Mask effect" aria-describedby={maskHelpId} aria-pressed={mask ? maskEnabled : undefined}
                        aria-haspopup={mask ? undefined : 'dialog'} aria-disabled={maskDisabled}
                        onClick={() => {
                          if (maskDisabled) return
                          if (!mask) { setMaskOpen(true); return }
                          setMaskEnabled(enabled => !enabled)
                          setView('preview')
                        }}
                        className={`peer relative grid h-9 w-9 place-items-center border focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-40 ${maskEnabled ? 'border-neutral-800 bg-neutral-800 text-white' : 'border-neutral-300 text-neutral-700 hover:border-neutral-500'}`}>
                        <Scan size={16} aria-hidden="true" />
                        {mask && !maskEnabled && <span aria-hidden="true" className="pointer-events-none absolute h-px w-3 -rotate-45 bg-current" />}
                      </button>
                      <span id={maskHelpId} role="tooltip" className="invisible pointer-events-none absolute left-full top-1/2 z-10 ml-2 w-48 -translate-y-1/2 border border-neutral-300 bg-white px-2 py-1 text-[11px] leading-tight text-neutral-700 shadow-sm group-hover/mask:visible peer-focus-visible:visible">
                        Limit the effect to a drawn area or tracked subject.
                      </span>
                    </div>
                    {mask && <button type="button" disabled={controlsDisabled} onClick={() => setMaskOpen(true)} className="px-1 py-2 text-xs text-neutral-600 underline underline-offset-2 disabled:opacity-40">Edit mask</button>}
                  </div>
                  {mask && <CheckBoxRow checked={Boolean(mask.invert)} disabled={controlsDisabled || !maskEnabled} onClick={() => {
                    setMask(current => current ? { ...current, invert: !current.invert } : current)
                    setView('preview')
                  }}>Invert mask</CheckBoxRow>}
                </div>
              )}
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
                <button type="button" disabled={controlsDisabled} onClick={() => setSeed(randomSeed())} className="flex items-center gap-1.5 text-[11px] text-neutral-500 hover:text-neutral-800 disabled:opacity-40">
                  <Dices size={12} /> reroll
                </button>
              )}
            </div>
            <p className="mt-2 font-mono text-[11px] text-neutral-500">MP4 · H.264{keepAudio ? ' · AAC if present' : ''}</p>
            {keepAudio && hasSection && !needsTwo && <p className="mt-1 text-xs leading-relaxed text-neutral-500">Repeated frames can add silence. Clean footage stays in sync.</p>}
          </Section>

          <div className="p-3">
            {license.mode === 'expired' ? (
              <div className="space-y-2">
                <p className="text-[12px] text-neutral-700">Trial finished. Enter a license key to keep moshing.</p>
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
            ) : (
              <>
                <button
                  type="button"
                  disabled={!ready || controlsDisabled}
                  onClick={() => run(seed)}
                  style={ready && !controlsDisabled ? { background: 'var(--accent)' } : undefined}
                  className="w-full rounded-md py-2.5 text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:bg-neutral-200 disabled:text-neutral-400"
                >
                  {working ? 'moshing…' : 'Mosh'}
                </button>
                {!ready && <p className="mt-2 text-center text-[11px] text-neutral-400">{needsTwo ? 'load two clips to begin' : 'load a clip to begin'}</p>}
                {license.mode === 'trial' && (
                  <p className="mt-2 text-center text-[10px] text-neutral-400">
                    trial · {license.remaining} mosh{license.remaining === 1 ? '' : 'es'} left
                  </p>
                )}
              </>
            )}
          </div>
        </aside>

        {/* viewport */}
        <main className="flex min-h-[42dvh] min-w-0 flex-1 flex-col bg-black md:min-h-0">
          <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
            {clipA && urlA && <div className={view === 'preview' ? 'absolute inset-4' : 'hidden'} aria-hidden={view !== 'preview' || undefined}>
              <EffectPreview key={urlA} clipA={clipA} clipB={clipB} sourceUrl={urlA}
                effect={effect} intensity={intensity} compression={compression} motionBlackBackground={activeMotionBlackBackground}
                frameRange={activeFrameRange} mask={activeMask} repeat={repeat}
                dropI={dropI} dropP={dropP} seed={seed} trimToFrameRange={trimToFrameRange}
                sectionStart={frameTimeline ? (frameTimeline.startTime ?? 0) + (trimToFrameRange ? frameTimeline.timestamps[frameRange.in] : 0) : undefined}
                aspectRatio={needsTwo ? 16 / 9 : sourceInfo && sourceInfo.height > 0 ? sourceInfo.width / sourceInfo.height : undefined}
                seekTime={previewSeek} active={view === 'preview'}
                enabled={!controlsDisabled && !maskOpen && !readingFrames} />
            </div>}
            {view === 'compare' && currentTake && keptTake && currentTake.id !== keptTake.id ? (
              <TakeComparison key={`${currentTake.id}:${keptTake.id}`} current={currentTake} kept={keptTake} />
            ) : (view === 'output' || view === 'kept') && resultUrl ? (
              <video key={resultUrl} src={resultUrl} className="h-full w-full object-contain" controls autoPlay loop playsInline />
            ) : view === 'b' && urlB ? (
              <video key={urlB} src={urlB} className="h-full w-full object-contain" autoPlay loop muted playsInline />
            ) : !clipA ? (
              <div className="text-center text-xs text-neutral-500">
                <MoshSprite />
                <div className="mt-4 text-neutral-300">no clip loaded</div>
                <div className="text-[11px] text-neutral-500">drop a video into the source panel</div>
                {!isDesktop && <button type="button" onClick={() => setStartOpen(true)} className="mt-2 min-h-10 text-[11px] text-neutral-400 underline underline-offset-4 hover:text-neutral-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-400">Getting started</button>}
              </div>
            ) : null}

            {working && (
              <div className="absolute inset-x-0 bottom-0 bg-black/70 px-4 py-2 backdrop-blur-sm">
                <div className="mb-1.5 flex items-baseline justify-between font-mono text-[11px] text-white">
                  <span>{phase || 'working'}</span>
                  <span className="tabular-nums text-white/60">{Math.round(progress * 100)}%</span>
                </div>
                <div className="h-0.5 w-full overflow-hidden rounded-full bg-white/15">
                  <div className="h-full rounded-full transition-[width] duration-200" style={{ width: `${Math.round(progress * 100)}%`, background: 'var(--accent)' }} />
                </div>
              </div>
            )}
          </div>

          {selectedTake && (view === 'output' || view === 'kept' || view === 'compare') && (
            <details className="border-t border-neutral-800 bg-neutral-950 px-4 py-2 font-mono text-xs leading-relaxed text-neutral-400" aria-label="Export details">
              <summary className="cursor-pointer marker:text-neutral-600">
                <span>take {selectedTake.id} · {EFFECTS.find((item) => item.id === selectedTake.recipe.effect)?.name}</span>
                <span className="ml-4">{selectedTake.info ? describeMedia(selectedTake.info) : 'reading export details…'}</span>
              </summary>
              <p className="mt-2 break-words">{selectedTake.sourceName} · {selectedTake.recipe.trimToFrameRange ? 'trimmed export' : 'whole source'} · {describeTakeParameters(selectedTake.recipe)} · seed {selectedTake.recipe.seed}</p>
              <p className="mt-1">Takes stay in this tab. Download to keep them.</p>
            </details>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-800 bg-neutral-950 px-4 py-2">
            <div className="flex flex-wrap items-center gap-1">
              {clipA && <Tab active={view === 'preview'} onClick={() => setView('preview')}>preview</Tab>}
              {clipB && <Tab active={view === 'b'} onClick={() => setView('b')}>source B</Tab>}
              {currentTake && <Tab active={view === 'output'} onClick={() => setView('output')}>current · {currentTake.id}</Tab>}
              {keptTake && <Tab active={view === 'kept'} onClick={() => setView('kept')}>kept · {keptTake.id}</Tab>}
              {currentTake && keptTake && currentTake.id !== keptTake.id && <Tab active={view === 'compare'} onClick={() => setView('compare')}>compare</Tab>}
            </div>

            <div className="flex flex-wrap items-center gap-2">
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
                  {isDesktop ? (
                    <button type="button" disabled={controlsDisabled} onClick={saveResult} style={{ background: 'var(--accent)' }} className="flex items-center gap-1.5 rounded px-3 py-1.5 text-[11px] font-medium text-white hover:opacity-90">
                      <Download size={12} /> {saving ? 'saving…' : resultSaved ? 'saved · save again…' : 'save…'}
                    </button>
                  ) : (
                    <a href={selectedTake.url} download={selectedTake.filename} style={{ background: 'var(--accent)' }} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white hover:opacity-90">
                      <Download size={12} /> download
                    </a>
                  )}
                </>
              )}
            </div>
          </div>
        </main>
      </div>

      {desktopOpen && <AboutModal version={releaseVersion} onClose={() => setDesktopOpen(false)} />}
      {startOpen && <StartModal onClose={closeStart} />}
      {maskOpen && clipA && <MaskEditor file={clipA} value={mask} onChange={value => { setMask(value); setMaskEnabled(!!value && (!mask || maskEnabled)) }} onClose={() => setMaskOpen(false)} />}
      <EffectDemo containerRef={sidebarRef} effectValues={effectValues} compression={compression} motionBlackBackground={motionBlackBackground} disabled={controlsDisabled || startOpen || maskOpen || desktopOpen} />
    </div>
  )
}

/* ---------- primitives ---------- */

// A small datamosh mascot — a little monitor that blinks and occasionally
// glitches (RGB-split). Pure CSS/SVG, sits in the empty viewport for a bit of vibe.
function MoshSprite() {
  return (
    <div className="dmosh-sprite" aria-hidden>
      <svg width="84" height="84" viewBox="0 0 32 32" fill="none">
        <rect x="4" y="6" width="24" height="17" rx="3" stroke="var(--accent)" strokeWidth="1.5" fill="rgba(255,255,255,0.04)" />
        <rect className="eye" x="11" y="12" width="3" height="4" rx="1" fill="#e5e5e5" />
        <rect className="eye" x="18" y="12" width="3" height="4" rx="1" fill="#e5e5e5" />
        <rect x="13" y="19" width="6" height="1.6" rx="0.8" fill="#a1a1aa" />
        <rect x="14.5" y="23" width="3" height="3" fill="var(--accent)" />
        <rect x="10" y="26" width="12" height="1.6" rx="0.8" fill="#52525b" />
      </svg>
    </div>
  )
}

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



function Chip({ active, disabled, onClick, children }: { active: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button" disabled={disabled} onClick={onClick}
      style={active ? { borderColor: 'var(--accent)', color: 'var(--accent-soft)' } : undefined}
      className={['rounded border px-2 py-1 text-[11px] transition-colors disabled:opacity-40', active ? 'bg-neutral-50' : 'border-neutral-300 text-neutral-500 hover:border-neutral-400'].join(' ')}
    >
      {children}
    </button>
  )
}

function CheckBoxRow({ checked, disabled, onClick, children }: { checked: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return <label className={`relative flex cursor-pointer items-center gap-2 text-[12px] text-neutral-700 ${disabled ? 'cursor-default opacity-40' : ''}`}>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={onClick} className="peer sr-only" />
    <span aria-hidden="true" className="flex h-3.5 w-3.5 shrink-0 items-center justify-center border peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-neutral-600" style={checked ? { background: 'var(--accent)', borderColor: 'var(--accent)' } : { borderColor: '#d4d4d4' }}>{checked && <span className="h-1.5 w-1.5 bg-white" />}</span>
    {children}
  </label>
}

function CheckRow({ checked, disabled, onClick, children }: { checked: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={checked} disabled={disabled} onClick={onClick} className="flex items-center gap-2 text-[12px] text-neutral-700 disabled:opacity-40">
      <span className="flex h-3.5 w-3.5 items-center justify-center rounded-sm border" style={checked ? { background: 'var(--accent)', borderColor: 'var(--accent)' } : { borderColor: '#d4d4d4' }}>
        {checked && <span className="h-1.5 w-1.5 rounded-[1px] bg-white" />}
      </span>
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
  const [over, setOver] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const take = (files: FileList | null) => {
    const f = files?.[0]
    if (disabled || !f) return
    if (!f.type.startsWith('video/') && !/\.(mp4|mov|m4v|webm|avi|mkv|mpg|mpeg|mts|m2ts|3gp)$/i.test(f.name)) {
      setFileError('Choose a video file, such as MP4, MOV or WebM.')
      return
    }
    setFileError(null)
    onFile(f)
  }

  return (
    <div>
      <div className="relative focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-neutral-600"
        onDragOver={(e) => { e.preventDefault(); if (!disabled) setOver(true) }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files) }}>
        <input ref={pickerRef} id={inputId} type="file" accept="video/*,.mp4,.mov,.m4v,.webm,.avi,.mkv,.mpg,.mpeg,.mts,.m2ts,.3gp" aria-label={label === 'clip' ? 'Browse video' : `Browse clip ${label}`} disabled={disabled}
          className={file ? 'sr-only' : 'absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed'}
          onChange={(e) => { take(e.currentTarget.files); e.currentTarget.value = '' }} />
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
        </div> : <div aria-hidden="true" style={over ? { borderColor: 'var(--accent)' } : undefined}
          className={['flex w-full items-center gap-2 rounded-md border border-dashed px-2.5 py-3 text-left text-[12px] transition-colors', disabled ? 'opacity-40' : '', over ? 'bg-neutral-50' : 'border-neutral-300 text-neutral-500 hover:border-neutral-400'].join(' ')}>
          <span className="font-mono text-[10px] text-neutral-400">{label}</span>
          <span className="text-neutral-500">drop a video or browse</span>
        </div>}
      </div>
      {fileError && <p role="alert" className="mt-2 text-xs text-red-600">{fileError}</p>}
    </div>
  )
}
