import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ExternalLink, Github, Info, Menu, Download as DownloadIcon, X } from 'lucide-react'
import type { MoshEffect } from '../mosh/datamosh'
import { effectFilm, useReducedMotion, useUniformFit, type MobileTab } from './mobileLayout'
import { exampleClip } from './exampleClip'
import './mobileEditor.css'

/** Plays only while on screen; holds the first frame for reduced motion. */
export function Film({ src, className }: { src: string; className?: string }) {
  const video = useRef<HTMLVideoElement>(null)
  const reduced = useReducedMotion()
  useEffect(() => {
    const element = video.current
    if (!element) return
    element.muted = true
    if (reduced) { element.pause(); return }
    // Older engines return nothing from play(); a blocked autoplay just keeps the first frame.
    const play = () => { try { void element.play()?.catch(() => {}) } catch { /* Not playable here. */ } }
    if (typeof IntersectionObserver === 'undefined') { play(); return }
    const observer = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) play(); else element.pause() }, { threshold: 0.2 })
    observer.observe(element)
    return () => observer.disconnect()
  }, [reduced, src])
  return <video ref={video} src={exampleClip(src)} muted loop playsInline preload="metadata" aria-hidden="true" tabIndex={-1} className={`m-film ${className ?? ''}`} />
}

export interface FilmEffect { id: MoshEffect; name: string; value: number }

export function FilmGrid({ effects, selected, disabled, blackBackground, onPick }: {
  effects: readonly FilmEffect[]; selected: MoshEffect; disabled?: boolean; blackBackground?: boolean; onPick: (effect: MoshEffect) => void
}) {
  const fit = useUniformFit<HTMLDivElement>(effects.length)
  return <div className="m-pad-x">
    <p className="m-note">Every tile plays the effect at your current setting.</p>
    <div ref={fit} role="toolbar" aria-label="Effects" className="m-film-grid">
      {effects.map(effect => {
        const film = effectFilm(effect.id, effect.value, blackBackground)
        const on = effect.id === selected
        return <button key={effect.id} type="button" aria-pressed={on} disabled={disabled} onClick={() => onPick(effect.id)} className="m-film-tile">
          <Film src={film.src} />
          <span className="m-film-name"><span className="m-lamp" aria-hidden="true" /><span data-fit>{effect.name}</span></span>
          <span className="m-film-caption" data-fit>{film.caption.replace(/^example /, '')}</span>
        </button>
      })}
    </div>
  </div>
}

export function TuneHeader({ effect, name, blurb, value, blackBackground, transitionExample, onChange }: {
  effect: MoshEffect; name: string; blurb: string; value: number; blackBackground?: boolean; transitionExample?: boolean; onChange: () => void
}) {
  const film = effectFilm(effect, value, blackBackground)
  return <>
    <div className="m-tune-title">
      <span className="m-lamp is-on" aria-hidden="true" />
      <h2>{name}</h2>
      <button type="button" onClick={onChange} className="m-text-button">change</button>
    </div>
    <div className="m-tune-film">
      {transitionExample ? <>
        <img src="/datamosh-transition/poster.jpg" alt="" className="m-film" />
        <div><p className="m-mono">Flowers → Spiral</p><p className="m-blurb">Try Cut for a shorter melt. Open Clip to replace either video.</p></div>
      </> : <>
        <Film src={film.src} />
        <div><p className="m-mono">{film.caption}</p><p className="m-blurb">{blurb}</p></div>
      </>}
    </div>
  </>
}

export function MobileTopBar({ compare, onCompare, onBrand, links }: {
  compare: boolean; onCompare: () => void; onBrand: () => void
  links: { about: string; buy: string; release: string; releaseLabel: string; github: string }
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [open])
  return <header className="m-topbar">
    <h1><button type="button" onClick={onBrand} aria-label="Getting started with dmosh" className="m-brand">dmosh</button></h1>
    <button type="button" aria-label="Comparison slider" aria-pressed={compare} onClick={onCompare} className="m-icon-button">
      <span className="gel-symbol gel-compare" aria-hidden="true" />
    </button>
    <button type="button" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(value => !value)} className="m-icon-button">
      {open ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
    </button>
    {open && <nav aria-label="dmosh links" className="m-menu" onClick={() => setOpen(false)}>
      <a href={links.about}><Info size={15} aria-hidden="true" />About datamoshing</a>
      <a href={links.buy}><DownloadIcon size={15} aria-hidden="true" />Desktop build</a>
      <a href={links.release} target="_blank" rel="noreferrer"><ExternalLink size={15} aria-hidden="true" />Release {links.releaseLabel}</a>
      <a href={links.github} target="_blank" rel="noreferrer"><Github size={15} aria-hidden="true" />Source on GitHub</a>
    </nav>}
  </header>
}

export function MobileDock({ tab, disabledTabs, busy, onTab, exportKey }: {
  tab: MobileTab; disabledTabs: ReadonlySet<MobileTab>; busy?: boolean; onTab: (tab: MobileTab) => void; exportKey: ReactNode
}) {
  const fit = useUniformFit<HTMLElement>(tab)
  const tabs: [MobileTab, string][] = [['clip', 'Clip'], ['effect', 'Effect'], ['tune', 'Tune'], ['section', 'Section']]
  return <nav ref={fit} aria-label="Editor panels" className="m-dock" data-busy={busy || undefined}>
    {tabs.map(([id, label]) => <button key={id} type="button" aria-pressed={tab === id} disabled={disabledTabs.has(id) || busy} onClick={() => onTab(id)} className="m-tab">
      <span className="m-tab-bar" aria-hidden="true" /><span data-fit>{label}</span>
    </button>)}
    <div className="m-dock-key">{exportKey}</div>
  </nav>
}

export function RenderPanel({ take, effectName, setting, progress, phase }: { take: number; effectName: string; setting: string; progress: number; phase: string }) {
  const percent = Math.round(Math.max(0, Math.min(1, progress)) * 100)
  return <div className="m-pad">
    <h2 className="m-heading">Rendering take {take}</h2>
    <p className="m-mono">{effectName}{setting ? ` · ${setting}` : ''} · MP4</p>
    <div className="m-progress" role="progressbar" aria-label="Rendering progress" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${percent}%` }} /></div>
    <p className="m-mono m-progress-row"><span>{phase || 'starting'}</span><span>{percent}%</span></p>
    <p className="m-note">Keep this tab open. Your phone does the rendering.</p>
  </div>
}

export function TakePanel({ id, summary, saved, onDownload, onShare, onCompare, onKeep, kept, onReset, onContinue, disabled }: {
  id: number; summary: string; saved: boolean; onDownload: () => void; onShare?: () => void; onCompare?: () => void
  onKeep?: () => void; kept?: boolean; onReset: () => void; onContinue: () => void; disabled?: boolean
}) {
  const fit = useUniformFit<HTMLDivElement>(`${id}${!!onShare}${!!onCompare}`)
  return <div ref={fit} className="m-pad">
    <h2 className="m-heading">Take {id} {saved ? 'downloaded' : 'is ready'}</h2>
    <p className="m-mono">{summary}</p>
    <button type="button" disabled={disabled} onClick={onDownload} className="m-gel-button"><span className="gel-symbol gel-download" aria-hidden="true" /><span data-fit>{saved ? 'Download again' : 'Save video'}</span></button>
    <div className="m-button-row">
      {onShare && <button type="button" disabled={disabled} onClick={onShare} className="m-outline-button"><span data-fit>Share…</span></button>}
      {onCompare && <button type="button" disabled={disabled} onClick={onCompare} className="m-outline-button"><span data-fit>Compare takes</span></button>}
      {onKeep && <button type="button" disabled={disabled || kept} onClick={onKeep} className="m-outline-button"><span data-fit>{kept ? 'Kept' : 'Keep this take'}</span></button>}
      <button type="button" disabled={disabled} onClick={onReset} className="m-outline-button"><span data-fit>Reset</span></button>
    </div>
    <button type="button" onClick={onContinue} className="m-text-button m-continue">Keep moshing</button>
  </div>
}

export function EmptyClipPanel({ picker, onSample, sampleBusy, links }: {
  picker: ReactNode; onSample: () => void; sampleBusy: boolean
  links: { about: string; transition: string; buy: string }
}) {
  return <div className="m-pad">
    <h2 className="m-heading m-heading-lg">Datamosh a video</h2>
    <p className="m-body">Make a glitch effect in your browser for free. Your video stays on your device.</p>
    <div className="m-choose">{picker}</div>
    <button type="button" onClick={onSample} disabled={sampleBusy} className="m-outline-button m-full">{sampleBusy ? 'Loading sample…' : 'Try the sample clip'}</button>
    <div className="m-clip-links">
      <p>Files over 40 MB can be slow on phones. Try the <a href={links.buy}>desktop app</a> for larger clips.</p>
      <nav aria-label="Datamoshing tutorials">
        <a href={links.about}>How to datamosh</a>
        <a href={links.transition}>Two-clip transition</a>
      </nav>
    </div>
  </div>
}

const VIDEO_PATTERN = /\.(mp4|mov|m4v|webm|avi|mkv|mpg|mpeg|mts|m2ts|3gp)$/i

export function VideoPickButton({ inputRef, disabled, onFile }: { inputRef?: React.Ref<HTMLInputElement>; disabled?: boolean; onFile: (file: File) => void }) {
  const [error, setError] = useState<string | null>(null)
  return <>
    <label className="m-gel-button" data-disabled={disabled || undefined}>
      <input ref={inputRef} type="file" accept="video/*,.mp4,.mov,.m4v,.webm,.avi,.mkv,.mpg,.mpeg,.mts,.m2ts,.3gp" aria-label="Browse video" disabled={disabled} className="sr-only"
        onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (!file) return
          if (!file.type.startsWith('video/') && !VIDEO_PATTERN.test(file.name)) { setError('Choose a video file, such as MP4, MOV or WebM.'); return }
          setError(null)
          onFile(file)
        }} />
      <span>Choose a video</span>
    </label>
    {error && <p role="alert" className="m-error">{error}</p>}
  </>
}
