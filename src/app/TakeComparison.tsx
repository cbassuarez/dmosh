import { useEffect, useRef, useState } from 'react'
import { Pause, Play, Volume2, VolumeX } from 'lucide-react'
import { formatTime } from './mediaInfo'
import type { Take } from './takes'

export default function TakeComparison({ current, kept }: { current: Take; kept: Take }) {
  const currentVideo = useRef<HTMLVideoElement>(null)
  const keptVideo = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(true)
  const [sound, setSound] = useState(false)
  const [playbackError, setPlaybackError] = useState<string | null>(null)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(Math.max(current.info?.duration ?? 0, kept.info?.duration ?? 0))

  useEffect(() => {
    const a = currentVideo.current
    const b = keptVideo.current
    if (!a || !b) return
    let frame = 0
    let lastUpdate = 0
    let disposed = false
    const play = (video: HTMLVideoElement) => {
      void video.play().catch(() => {
        if (!disposed) { setPlaying(false); setPlaybackError('Press Play to start comparison.') }
      })
    }
    const sync = (stamp: number) => {
      if (disposed) return
      const aDuration = Number.isFinite(a.duration) ? a.duration : 0
      const bDuration = Number.isFinite(b.duration) ? b.duration : 0
      const master = aDuration >= bDuration ? a : b
      const follower = master === a ? b : a
      const maxDuration = Math.max(aDuration, bDuration)
      if (playing && master.ended) {
        a.currentTime = 0
        b.currentTime = 0
        play(a)
        play(b)
      }
      const target = Math.min(master.currentTime, Math.max(0, follower.duration - 0.001))
      const frameDuration = 1 / Math.max(current.info?.fps ?? 24, kept.info?.fps ?? 24)
      if (Number.isFinite(target) && Math.abs(follower.currentTime - target) > frameDuration) follower.currentTime = target
      if (playing && master.currentTime < follower.duration - 0.05 && follower.paused) play(follower)
      if (stamp - lastUpdate > 100) {
        setTime(master.currentTime)
        setDuration(maxDuration)
        lastUpdate = stamp
      }
      frame = requestAnimationFrame(sync)
    }
    if (playing) { play(a); play(b) } else { a.pause(); b.pause() }
    frame = requestAnimationFrame(sync)
    return () => { disposed = true; cancelAnimationFrame(frame); a.pause(); b.pause() }
  }, [current.url, kept.url, current.info?.fps, kept.info?.fps, playing])

  const seek = (value: number) => {
    for (const video of [currentVideo.current, keptVideo.current]) {
      if (video && Number.isFinite(video.duration)) video.currentTime = Math.min(value, Math.max(0, video.duration - 0.001))
    }
    setTime(value)
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-3" aria-label="Compare takes">
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-3">
        <figure className="flex min-h-0 min-w-0 flex-col">
          <figcaption className="mb-2 text-sm text-neutral-400">Kept · take {kept.id}</figcaption>
          <video ref={keptVideo} src={kept.url} muted playsInline preload="auto" className="min-h-0 w-full flex-1 object-contain" aria-label="Kept take comparison" />
        </figure>
        <figure className="flex min-h-0 min-w-0 flex-col">
          <figcaption className="mb-2 text-sm text-neutral-400">Current · take {current.id}</figcaption>
          <video ref={currentVideo} src={current.url} muted={!sound} playsInline preload="auto" className="min-h-0 w-full flex-1 object-contain" aria-label="Current take comparison" />
        </figure>
      </div>
      <div className="flex items-center gap-3 text-neutral-300">
        <button type="button" onClick={() => { setPlaybackError(null); setPlaying((v) => !v) }} aria-label={playing ? 'Pause comparison' : 'Play comparison'} className="flex h-9 w-9 shrink-0 items-center justify-center border border-neutral-700 hover:border-neutral-400">{playing ? <Pause size={16} /> : <Play size={16} />}</button>
        <input type="range" aria-label="Comparison position" min={0} max={duration || 1} step={0.01} value={Math.min(time, duration || 1)} disabled={!duration} onChange={(e) => seek(Number(e.target.value))} className="dmosh-range h-1 min-w-0 flex-1 appearance-none bg-neutral-700" />
        <span className="font-mono text-xs tabular-nums">{formatTime(time)}</span>
        <button type="button" onClick={() => setSound((v) => !v)} aria-label={sound ? 'Mute current take' : 'Hear current take'} className="flex h-9 w-9 shrink-0 items-center justify-center border border-neutral-700 hover:border-neutral-400">{sound ? <Volume2 size={16} /> : <VolumeX size={16} />}</button>
      </div>
      <p className="text-xs text-neutral-500" role={playbackError ? 'status' : undefined}>{playbackError ?? 'Same playback time. A shorter take holds its last frame. Sound follows the current take.'}</p>
    </div>
  )
}
