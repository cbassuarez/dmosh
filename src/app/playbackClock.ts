import { useMemo, useRef } from 'react'
import { formatTime } from './mediaInfo'

/** Only the native playhead and its readout change as the media clock advances. */
export function useTransportClock() {
  const range = useRef<HTMLInputElement>(null)
  const readout = useRef<HTMLSpanElement>(null)
  return useMemo(() => {
    let time = 0
    let end = 0
    let enabled = true
    let blank = false
    let clockText: SVGTextElement | null = null
    const write = (seconds = time, duration = end) => {
      end = Number.isFinite(duration) ? Math.max(0, duration) : 0
      time = Math.min(Math.max(0, seconds), end)
      const input = range.current
      if (!input || !readout.current) return
      const max = String(end || 1)
      if (input.max !== max) input.max = max
      input.disabled = !enabled || !end
      input.value = String(time)
      const percent = (end ? time / end * 100 : 0) + '%'
      const rail = input.parentElement
      if (rail && rail.style.getPropertyValue('--seek-position') !== percent) {
        rail.style.setProperty('--seek-position', percent)
      }
      const position = blank ? '–:––.––' : formatTime(time)
      const length = blank ? '–:––.––' : formatTime(end)
      const text = position + ' / ' + length
      if (readout.current.dataset.time !== text || !input.hasAttribute('aria-valuetext')) {
        readout.current.dataset.time = text
        if (!clockText || !readout.current.contains(clockText)) clockText = readout.current.querySelector('text')
        if (clockText) clockText.textContent = text
        input.setAttribute('aria-valuetext', position + ' of ' + length)
      }
    }
    return { range, readout, write, enable(value: boolean, hidden = false) { enabled = value; blank = hidden; write() } }
  }, [])
}

export type PlaybackClock = ReturnType<typeof useTransportClock>

/** Media events update paused seeks and restart observation after buffering.
 * During playback the master clock is sampled immediately before screen paint. */
export function observePlayback(
  videos: HTMLVideoElement[],
  getMaster: () => HTMLVideoElement,
  active: () => boolean,
  update: () => void,
) {
  let frame: number | null = null
  const waiting = new WeakSet<HTMLVideoElement>()
  const stop = () => {
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
  }
  const refresh = () => {
    if (document.hidden) { stop(); return }
    update()
    const master = getMaster()
    if (!active() || master.paused || master.seeking || master.ended || waiting.has(master) || master.readyState < 2) { stop(); return }
    if (frame === null) frame = requestAnimationFrame(() => { frame = null; refresh() })
  }
  const events = ['loadedmetadata', 'loadeddata', 'durationchange', 'canplay', 'playing', 'pause', 'waiting', 'seeking', 'seeked', 'timeupdate', 'ended']
  const mediaEvent = (event: Event) => {
    const media = event.currentTarget as HTMLVideoElement
    if (event.type === 'waiting') waiting.add(media)
    if (event.type === 'playing' || event.type === 'canplay') waiting.delete(media)
    if (event.type !== 'timeupdate' || frame === null) refresh()
  }
  for (const video of videos) for (const event of events) video.addEventListener(event, mediaEvent)
  document.addEventListener('visibilitychange', refresh)
  refresh()
  return () => {
    stop()
    for (const video of videos) for (const event of events) video.removeEventListener(event, mediaEvent)
    document.removeEventListener('visibilitychange', refresh)
  }
}
