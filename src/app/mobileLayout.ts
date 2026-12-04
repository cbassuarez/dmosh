import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MoshEffect } from '../mosh/datamosh'
import { effectDemoDetent, effectValueText } from './effectControls'

export type MobileTab = 'clip' | 'effect' | 'tune' | 'section'

const MOBILE_QUERY = '(max-width: 767px), (max-height: 520px) and (orientation: landscape) and (pointer: coarse)'

/** Phones get the full-bleed editor. The desktop app and wide windows keep the sidebar. */
export function useMobileLayout(isDesktop: boolean) {
  const query = () => !isDesktop && typeof window !== 'undefined' && !!window.matchMedia?.(MOBILE_QUERY).matches
  const [mobile, setMobile] = useState(query)
  useEffect(() => {
    if (isDesktop || !window.matchMedia) return
    const list = window.matchMedia(MOBILE_QUERY)
    const change = () => setMobile(list.matches)
    change()
    list.addEventListener('change', change)
    return () => list.removeEventListener('change', change)
  }, [isDesktop])
  return mobile
}

export function useReducedMotion() {
  const [reduced, setReduced] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
  useEffect(() => {
    const list = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!list) return
    const change = () => setReduced(list.matches)
    list.addEventListener('change', change)
    return () => list.removeEventListener('change', change)
  }, [])
  return reduced
}

/**
 * Keeps every `[data-fit]` label in a group on one line at one shared size:
 * the longest label decides the scale, so siblings never mix type sizes.
 */
export function useUniformFit<T extends HTMLElement>(key: unknown) {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    const fit = () => {
      root.style.setProperty('--fit', '1')
      let scale = 1
      for (const label of root.querySelectorAll<HTMLElement>('[data-fit]')) {
        if (label.clientWidth > 0 && label.scrollWidth > label.clientWidth) scale = Math.min(scale, label.clientWidth / label.scrollWidth)
      }
      // Glyph hinting isn't perfectly linear, so step down until nothing overflows.
      const labels = [...root.querySelectorAll<HTMLElement>('[data-fit]')]
      for (scale = Math.max(0.6, Math.floor(scale * 1000) / 1000); ; scale = Math.max(0.6, scale - 0.01)) {
        root.style.setProperty('--fit', String(scale))
        if (scale <= 0.6 || labels.every(label => label.clientWidth === 0 || label.scrollWidth <= label.clientWidth)) break
      }
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(fit)
    observer.observe(root)
    void document.fonts?.ready.then(fit)
    return () => observer.disconnect()
  }, [key])
  return ref
}

/** The same film the desktop sidebar shows on hover: nearest labelled setting, ties to the lower one. */
export function effectFilm(effect: MoshEffect, value: number, blackBackground = false) {
  const detent = effectDemoDetent(effect, value)
  if (detent === undefined) return { src: `/examples/effects/${effect}-preview.mp4`, caption: 'fixed recipe' }
  const variant = effect === 'motionExtraction' && blackBackground ? 'motionExtraction-black' : effect
  return { src: `/examples/effects/detents/${variant}-${detent}.mp4`, caption: `example at ${effectValueText(effect, detent)}` }
}
