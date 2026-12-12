import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { MoshEffect } from '../mosh/datamosh'
import { normalizeCodecCompression } from '../mosh/codecCompression'
import { effectDemoDetent, type SliderDemo } from './effectControls'
import { exampleClip } from './exampleClip'
import './effectDemo.css'

interface Target { anchor: HTMLElement; control: SliderDemo; detent?: number }
interface Placement { left: number; top: number; width: number; height: number }
interface Props {
  containerRef: RefObject<HTMLElement>
  effectValues: Readonly<Record<MoshEffect, number>>
  compression: number
  motionBlackBackground?: boolean
  disabled?: boolean
}

const DELAY = 140
const GAP = 8
const MARGIN = 8
const THUMB_RADIUS = 6
const MAX_DEMO_WIDTH = 144

function placementFor(anchor: HTMLElement, container: HTMLElement): Placement | null {
  const bounds = anchor.getBoundingClientRect()
  if (!anchor.isConnected || bounds.width <= 0 || bounds.height <= 0) return null
  const clip = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
  for (let parent = anchor.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent)
    const rect = parent.getBoundingClientRect()
    if (/auto|scroll|hidden|clip/.test(style.overflowX)) { clip.left = Math.max(clip.left, rect.left); clip.right = Math.min(clip.right, rect.right) }
    if (/auto|scroll|hidden|clip/.test(style.overflowY)) { clip.top = Math.max(clip.top, rect.top); clip.bottom = Math.min(clip.bottom, rect.bottom) }
  }
  if (bounds.left < clip.left - 1 || bounds.right > clip.right + 1 || bounds.top < clip.top - 1 || bounds.bottom > clip.bottom + 1) return null
  const sidebar = container.closest('aside')?.getBoundingClientRect() ?? container.getBoundingClientRect()
  const leftEdge = Math.max(0, sidebar.left) + MARGIN
  const rightEdge = Math.min(window.innerWidth, sidebar.right) - MARGIN
  const topEdge = Math.max(0, sidebar.top) + MARGIN
  const bottomEdge = Math.min(window.innerHeight, sidebar.bottom) - MARGIN
  const width = Math.min(MAX_DEMO_WIDTH, (rightEdge - leftEdge) / 2, (bottomEdge - topEdge) * 16 / 9)
  if (width < 80) return null
  const height = width * 9 / 16
  let top = bounds.top + (bounds.height - height) / 2
  // Keep the amount control visible while auditioning a setting.
  if (!(anchor instanceof HTMLButtonElement)) {
    const above = bounds.top - height - GAP
    const below = bounds.bottom + GAP
    if (above >= topEdge) top = above
    else if (below + height <= bottomEdge) top = below
    else return null
  }
  return { left: rightEdge - width, top: Math.max(topEdge, Math.min(top, bottomEdge - height)), width, height }
}

function DemoVideo({ src, reducedMotion, onError }: { src: string; reducedMotion: boolean; onError: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const element = video.current
    if (element) {
      // Restore the source when StrictMode replays setup after its cleanup.
      element.setAttribute('src', src)
      element.load()
    }
    return () => {
      if (!element) return
      element.pause()
      element.removeAttribute('src')
      element.load()
    }
  }, [src])
  useEffect(() => {
    const element = video.current
    if (!element) return
    element.muted = true
    if (reducedMotion) { element.pause(); if (element.currentTime) element.currentTime = 0 }
    else void element.play().catch(() => { /* Keep the decoded first frame if autoplay is blocked. */ })
  }, [reducedMotion])
  return <video ref={video} data-effect-demo-video muted loop playsInline preload="auto" tabIndex={-1}
    className="effect-demo-video" style={{ visibility: ready ? 'visible' : 'hidden' }}
    onLoadedData={() => { if (reducedMotion) video.current?.pause(); setReady(true) }} onError={onError} />
}

function isDisabled(anchor: HTMLElement) {
  return anchor instanceof HTMLButtonElement ? anchor.disabled : !!anchor.querySelector<HTMLInputElement>('input[type="range"]')?.disabled
}

function demoTarget(anchor: HTMLElement, clientX?: number): Target {
  const control = anchor.dataset.effectDemo as SliderDemo
  const input = anchor.querySelector<HTMLInputElement>('input[type="range"]')
  if (!input || clientX === undefined) return { anchor, control }
  const bounds = input.getBoundingClientRect()
  const progress = Math.max(0, Math.min(1, (clientX - bounds.left - THUMB_RADIUS) / Math.max(1, bounds.width - 2 * THUMB_RADIUS)))
  const value = Number(input.min) + progress * (Number(input.max) - Number(input.min))
  const detent = control === 'compression' ? normalizeCodecCompression(value) : effectDemoDetent(control, value)
  return { anchor, control, detent }
}

/** One demo for the focused or hovered effect, or the labeled detent under the pointer. */
export default function EffectDemo({ containerRef, effectValues, compression, motionBlackBackground = false, disabled = false }: Props) {
  const hovered = useRef<Target | null>(null)
  const focused = useRef<Target | null>(null)
  const suppressed = useRef(new Set<HTMLElement>())
  const [target, setTarget] = useState<Target | null>(null)
  const [shown, setShown] = useState<Target | null>(null)
  const [placement, setPlacement] = useState<Placement | null>(null)
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
  const dismiss = useCallback(() => {
    if (hovered.current) suppressed.current.add(hovered.current.anchor)
    if (focused.current) suppressed.current.add(focused.current.anchor)
    setTarget(null)
    setShown(null)
  }, [])

  useEffect(() => {
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!motion) return
    const update = () => setReducedMotion(motion.matches)
    motion.addEventListener('change', update)
    return () => motion.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    const container = containerRef.current
    if (!container || disabled) return
    const denied = suppressed.current
    const anchorFor = (element: EventTarget | null) => {
      const anchor = element instanceof Element ? element.closest<HTMLElement>('[data-effect-demo]') : null
      return anchor && container.contains(anchor) && !isDisabled(anchor) ? anchor : null
    }
    const choose = () => {
      const next = focused.current ?? hovered.current
      if (!next || denied.has(next.anchor) || document.hidden) { setTarget(null); return }
      setTarget(current => current?.anchor === next.anchor && current.control === next.control && current.detent === next.detent ? current : next)
    }
    const pointerIn = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || !window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return
      const anchor = anchorFor(event.target)
      if (!anchor || (event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget))) return
      hovered.current = demoTarget(anchor, event.clientX)
      focused.current = null
      denied.delete(anchor)
      choose()
    }
    const pointerMove = (event: PointerEvent) => {
      const previous = hovered.current
      if (!previous || event.pointerType === 'touch' || previous.detent === undefined || denied.has(previous.anchor)) return
      const next = demoTarget(previous.anchor, event.clientX)
      if (next.detent === previous.detent) return
      hovered.current = next
      choose()
    }
    const pointerOut = (event: PointerEvent) => {
      const anchor = anchorFor(event.target)
      if (!anchor || (event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget))) return
      if (hovered.current?.anchor === anchor) hovered.current = null
      choose()
    }
    const focusIn = (event: FocusEvent) => {
      const anchor = anchorFor(event.target)
      if (!anchor || !(event.target instanceof Element && event.target.matches(':focus-visible'))) return
      focused.current = demoTarget(anchor)
      denied.delete(anchor)
      choose()
    }
    const focusOut = (event: FocusEvent) => {
      const anchor = anchorFor(event.target)
      if (!anchor || (event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget))) return
      if (focused.current?.anchor === anchor) focused.current = null
      if (hovered.current?.anchor === anchor) hovered.current = null
      choose()
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss() }
    const visibility = () => { if (document.hidden) { dismiss(); hovered.current = null; focused.current = null } }
    container.addEventListener('pointerover', pointerIn)
    container.addEventListener('pointermove', pointerMove)
    container.addEventListener('pointerout', pointerOut)
    container.addEventListener('focusin', focusIn)
    container.addEventListener('focusout', focusOut)
    document.addEventListener('keydown', escape)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      container.removeEventListener('pointerover', pointerIn)
      container.removeEventListener('pointermove', pointerMove)
      container.removeEventListener('pointerout', pointerOut)
      container.removeEventListener('focusin', focusIn)
      container.removeEventListener('focusout', focusOut)
      document.removeEventListener('keydown', escape)
      document.removeEventListener('visibilitychange', visibility)
      hovered.current = null
      focused.current = null
      denied.clear()
      setTarget(null)
      setShown(null)
    }
  }, [containerRef, disabled, dismiss])

  useEffect(() => {
    setShown(null)
    const container = containerRef.current
    if (!target || !container || disabled) return
    let frame = 0
    let stopped = false
    let armed = false
    const measure = () => {
      frame = 0
      if (stopped) return
      const next = isDisabled(target.anchor) || document.hidden ? null : placementFor(target.anchor, container)
      if (!next) { stopped = true; dismiss(); return }
      setPlacement(previous => previous && Object.keys(next).every(key => previous[key as keyof Placement] === next[key as keyof Placement]) ? previous : next)
      if (armed) setShown(current => current === target ? current : target)
    }
    const schedule = () => { if (!stopped && !frame) frame = requestAnimationFrame(measure) }
    const timer = window.setTimeout(() => { armed = true; measure() }, DELAY)
    // Capture scrolls from the clipped sidebar as well as the document.
    window.addEventListener('scroll', schedule, true)
    window.addEventListener('resize', schedule)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    const sidebar = container.closest('aside')
    const watched = new Set<Element>([target.anchor, container, ...(container.parentElement ? [container.parentElement] : []), ...(sidebar ? [sidebar, ...sidebar.children] : [])])
    for (const element of watched) observer?.observe(element)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', schedule, true)
      window.removeEventListener('resize', schedule)
      observer?.disconnect()
    }
  }, [containerRef, disabled, dismiss, target])

  if (disabled || !target || shown !== target || !placement) return null
  const { control, detent: pointerDetent } = target
  const detent = pointerDetent ?? (control === 'compression'
    ? normalizeCodecCompression(compression)
    : effectDemoDetent(control, effectValues[control]))
  const variant = control === 'motionExtraction' && motionBlackBackground ? 'motionExtraction-black' : control
  const src = exampleClip(control === 'compression'
    ? `/examples/effects/compression/${detent}.mp4`
    : detent === undefined
      ? `/examples/effects/${control}-preview.mp4`
      : `/examples/effects/detents/${variant}-${detent}.mp4`)
  return createPortal(<div data-effect-demo-popup aria-hidden="true" className="effect-demo" style={placement}>
    <DemoVideo key={src} src={src} reducedMotion={reducedMotion} onError={dismiss} />
  </div>, document.body)
}
