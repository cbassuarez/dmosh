import { useEffect, useRef, useState } from 'react'
import { Volume2, VolumeX } from 'lucide-react'
import { PreviewTransport, TransportSurface } from './PreviewComparison'
import type { Take } from './takes'
import { observePlayback, useTransportClock } from './playbackClock'

export default function TakeComparison({ current, kept }: { current: Take; kept: Take }) {
  const currentVideo = useRef<HTMLVideoElement>(null)
  const keptVideo = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(true)
  const [sound, setSound] = useState(false)
  const [playbackError, setPlaybackError] = useState<string | null>(null)
  const clock = useTransportClock()

  useEffect(() => {
    const a = currentVideo.current
    const b = keptVideo.current
    if (!a || !b) return
    let disposed = false
    const play = (video: HTMLVideoElement) => {
      void video.play().catch(error => {
        if (!disposed && error?.name !== 'AbortError') { setPlaying(false); setPlaybackError('Press Play to start comparison.') }
      })
    }
    const duration = (media: HTMLVideoElement) => Number.isFinite(media.duration) ? media.duration : 0
    const masterVideo = () => duration(a) >= duration(b) ? a : b
    const sync = () => {
      if (disposed) return
      const master = masterVideo()
      const follower = master === a ? b : a
      if (playing && master.ended) {
        a.currentTime = 0
        b.currentTime = 0
        play(a)
        play(b)
      }
      const target = Math.min(master.currentTime, Math.max(0, follower.duration - 0.001))
      // Correct visible drift on the shared presentation clock, including VFR.
      if (Number.isFinite(target) && !follower.seeking && Math.abs(follower.currentTime - target) > 0.033) follower.currentTime = target
      if (playing && master.currentTime < follower.duration - 0.05 && follower.paused) play(follower)
      clock.write(master.currentTime, duration(master))
    }
    const visibility = () => {
      if (playing && !document.hidden) { play(a); play(b) }
      else { a.pause(); b.pause() }
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    const stopClock = observePlayback([a, b], masterVideo, () => playing, sync)
    return () => {
      disposed = true
      stopClock()
      document.removeEventListener('visibilitychange', visibility)
      a.pause()
      b.pause()
    }
  }, [current.url, kept.url, playing, clock])

  const seek = (value: number) => {
    for (const video of [currentVideo.current, keptVideo.current]) {
      if (video && Number.isFinite(video.duration)) video.currentTime = Math.min(value, Math.max(0, video.duration - 0.001))
    }
    clock.write(value)
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-3" aria-label="Compare takes">
      <TransportSurface className="relative grid min-h-0 flex-1 grid-cols-2 gap-3">
        <figure className="flex min-h-0 min-w-0 flex-col">
          <figcaption className="mb-2 text-sm text-neutral-400">Kept · take {kept.id}</figcaption>
          <video ref={keptVideo} src={kept.url} muted playsInline preload="auto" className="min-h-0 w-full flex-1 object-contain" aria-label="Kept take comparison" />
        </figure>
        <figure className="flex min-h-0 min-w-0 flex-col">
          <figcaption className="mb-2 text-sm text-neutral-400">Current · take {current.id}</figcaption>
          <video ref={currentVideo} src={current.url} muted={!sound} playsInline preload="auto" className="min-h-0 w-full flex-1 object-contain" aria-label="Current take comparison" />
        </figure>
        <PreviewTransport label="comparison" playing={playing} clock={clock} onSeek={seek}
          onToggle={() => { setPlaybackError(null); setPlaying(v => !v) }}>
          <button type="button" data-ink={sound ? 'volume' : 'mute'} onClick={() => setSound(v => !v)} aria-label={sound ? 'Mute current take' : 'Hear current take'}
            title={sound ? 'Mute current take' : 'Hear current take'}>{sound ? <Volume2 size={16} /> : <VolumeX size={16} />}</button>
        </PreviewTransport>
      </TransportSurface>
      <p className="text-xs text-neutral-500" role={playbackError ? 'status' : undefined}>{playbackError ?? 'Same playback time. A shorter take holds its last frame. Sound follows the current take.'}</p>
    </div>
  )
}
