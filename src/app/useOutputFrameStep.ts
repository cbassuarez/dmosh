import { useCallback, useEffect, useRef } from 'react'
import { inspectFrameTimeline, type FrameTimeline } from '../mosh/frameTimeline'

interface FrameStepOptions {
  url?: string
  getTime: () => number | undefined
  pause: () => void
  seek: (seconds: number) => void
  onError?: (message: string) => void
}

async function readTimeline(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error('Could not read video')
  return inspectFrameTimeline(await response.blob())
}

function adjacentTime(timeline: FrameTimeline, seconds: number, direction: -1 | 1) {
  const { timestamps, startTime = 0, endTime } = timeline
  const elapsed = seconds - startTime
  let low = 0
  let high = timestamps.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (timestamps[mid] <= elapsed + 0.000001) low = mid + 1
    else high = mid
  }
  const index = Math.max(0, Math.min(timestamps.length - 1, low - 1 + direction))
  // Seek just inside the sample to survive timebase rounding at its start.
  const start = timestamps[index]
  const width = (timestamps[index + 1] ?? endTime) - start
  return startTime + start + Math.min(0.00001, Math.max(0, width / 2))
}

/** Step on the displayed video's presentation clock. Sample metadata is read
 * only after a step request and retained only for this URL. */
export function useOutputFrameStep(options: FrameStepOptions) {
  const latest = useRef(options)
  latest.current = options
  const cache = useRef<{ url: string; controller: AbortController; timeline: Promise<FrameTimeline> }>()
  const revision = useRef(0)
  const cancel = useCallback(() => { revision.current++ }, [])
  useEffect(() => () => {
    cancel()
    cache.current?.controller.abort()
    cache.current = undefined
  }, [options.url, cancel])

  const step = useCallback(async (direction: -1 | 1) => {
    const { url, pause } = latest.current
    if (!url) return
    pause()
    const version = revision.current
    if (cache.current?.url !== url) {
      const controller = new AbortController()
      cache.current = { url, controller, timeline: readTimeline(url, controller.signal) }
    }
    try {
      const timeline = await cache.current.timeline
      const { getTime, seek } = latest.current
      const time = getTime()
      if (revision.current === version && latest.current.url === url && time !== undefined && Number.isFinite(time)) {
        seek(adjacentTime(timeline, time, direction))
      }
    } catch {
      if (cache.current?.url === url) cache.current = undefined
      if (revision.current === version && latest.current.url === url) latest.current.onError?.('Frame stepping is unavailable for this video.')
    }
  }, [])
  return { step, cancel }
}
