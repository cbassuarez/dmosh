import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Maximize, Volume2, VolumeX } from 'lucide-react'
import { PreviewTransport, TransportSurface } from './PreviewComparison'
import { useOutputFrameStep } from './useOutputFrameStep'
import { observePlayback, useTransportClock } from './playbackClock'
import './takePlayer.css'

export default function TakePlayer({ url, label, startMuted = false }: { url: string; label: string; startMuted?: boolean }) {
  const video = useRef<HTMLVideoElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(startMuted)
  const [volume, setVolume] = useState(1)
  const clock = useTransportClock()
  const [ratio, setRatio] = useState(16 / 9)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    const media = video.current
    if (!media) return
    return observePlayback([media], () => media, () => true, () => clock.write(media.currentTime, media.duration))
  }, [clock, url])
  const seek = (seconds: number) => {
    if (!video.current) return
    video.current.currentTime = seconds
    clock.write(video.current.currentTime, video.current.duration)
  }
  const { step, cancel } = useOutputFrameStep({ url, getTime: () => video.current?.currentTime, pause: () => video.current?.pause(), seek, onError: setNotice })
  const toggle = () => {
    const media = video.current
    if (!media) return
    cancel()
    setNotice('')
    if (media.paused) void media.play().catch(error => {
      if (error?.name !== 'AbortError') setNotice('Playback could not start. Try Play again.')
    })
    else media.pause()
  }
  const fullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else if (surface.current?.requestFullscreen) await surface.current.requestFullscreen()
      else (video.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null)?.webkitEnterFullscreen?.()
    } catch { setNotice('Full screen is unavailable in this window.') }
  }
  return <div className="take-player-fit">
    <TransportSurface ref={surface} className="take-player" style={{ '--take-ratio': ratio } as CSSProperties}>
      <video ref={video} src={url} aria-label={label} className="h-full w-full object-contain" autoPlay loop playsInline muted={muted}
        onLoadedMetadata={({ currentTarget: media }) => {
          if (media.videoWidth && media.videoHeight) setRatio(media.videoWidth / media.videoHeight)
        }}
        onPlay={() => { setPlaying(true); setNotice('') }} onPause={() => setPlaying(false)}
        onVolumeChange={({ currentTarget: media }) => { setMuted(media.muted); setVolume(media.volume) }} />
      <PreviewTransport label={label.toLowerCase()} playing={playing} clock={clock} onStep={step} onToggle={toggle}
        onSeek={seconds => { cancel(); seek(seconds) }}>
        <div className="take-player-audio">
          <button type="button" data-ink={muted || volume === 0 ? 'mute' : 'volume'} aria-label={muted ? 'Unmute audio' : 'Mute audio'} title={muted ? 'Unmute audio' : 'Mute audio'}
            onClick={() => setMuted(!muted)}>{muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}</button>
          <input type="range" aria-label="Volume" min={0} max={1} step={0.05} value={muted ? 0 : volume} onChange={({ target }) => {
            if (!video.current) return
            const next = Number(target.value)
            video.current.volume = next
            setVolume(next)
            setMuted(false)
          }} />
        </div>
        {(document.fullscreenEnabled || (video.current && 'webkitEnterFullscreen' in video.current)) &&
          <button type="button" data-ink="fullscreen" aria-label="Toggle full screen" title="Full screen" onClick={fullscreen}><Maximize size={15} /></button>}
      </PreviewTransport>
      {notice && <span className="effect-preview-activity" role="status">{notice}</span>}
    </TransportSurface>
  </div>
}
