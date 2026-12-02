import { createFile, type MP4ArrayBuffer } from 'mp4box'

export interface MediaInfo {
  width: number
  height: number
  duration: number
  fps: number | null
  hasAudio: boolean | null
}

// Container inspection: no decoding, pixel conversion or guesses from a filename.
// Unsupported containers stay unknown; the source video can still play normally.
export async function inspectMedia(blob: Blob): Promise<MediaInfo | null> {
  try {
    const buffer = await blob.arrayBuffer() as MP4ArrayBuffer
    buffer.fileStart = 0
    const file = createFile()
    let result: MediaInfo | null = null
    file.onError = () => {}
    file.onReady = (info) => {
      const track = info.videoTracks[0]
      if (!track) return
      const mediaTrack = track as typeof track & { duration?: number }
      const duration = mediaTrack.duration && track.timescale
        ? mediaTrack.duration / track.timescale
        : track.movie_duration / track.movie_timescale
      if (!Number.isFinite(duration) || duration <= 0) return
      result = {
        width: track.video.width,
        height: track.video.height,
        duration,
        fps: track.nb_samples > 0 ? track.nb_samples / duration : null,
        hasAudio: info.audioTracks.length > 0,
      }
    }
    file.appendBuffer(buffer)
    file.flush()
    return result
  } catch {
    return null
  }
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds)) return '—'
  const hundredths = Math.round(Math.max(0, seconds) * 100)
  return `${Math.floor(hundredths / 6000)}:${String(Math.floor(hundredths / 100) % 60).padStart(2, '0')}.${String(hundredths % 100).padStart(2, '0')}`
}

export function describeMedia(info: MediaInfo): string {
  const fps = info.fps == null ? '' : ` · ${Number(info.fps.toFixed(2))} fps`
  return `${info.width}×${info.height} · ${formatTime(info.duration)}${fps} · ${info.hasAudio == null ? 'audio unknown' : info.hasAudio ? 'audio' : 'silent'}`
}
