import { createFile, type MP4ArrayBuffer, type MP4Sample, type MP4VideoTrack } from 'mp4box'

export interface FrameTimeline { timestamps: number[]; endTime: number; width: number; height: number; startTime?: number }

/** Container sample CTS/duration, in display order; never average-FPS arithmetic. */
export async function inspectFrameTimeline(blob: Blob): Promise<FrameTimeline> {
  const mp4 = createFile()
  const samples: MP4Sample[] = []
  let video: MP4VideoTrack | undefined
  let failure: string | null = null
  mp4.onError = (message) => { failure = String(message) }
  mp4.onReady = info => {
    const track = info.videoTracks[0]
    if (!track) { failure = 'No video track'; return }
    video = track
    mp4.setExtractionOptions(track.id, null, { nbSamples: Number.POSITIVE_INFINITY })
    mp4.start()
  }
  mp4.onSamples = (_id, _user, batch) => { samples.push(...batch) }
  const bytes = await blob.arrayBuffer() as MP4ArrayBuffer
  bytes.fileStart = 0
  mp4.appendBuffer(bytes)
  mp4.flush()
  if (failure || !video?.nb_samples || samples.length !== video.nb_samples) throw new Error(failure ?? 'Could not read every source frame timestamp.')
  samples.sort((a, b) => a.cts / a.timescale - b.cts / b.timescale)
  const origin = samples[0].cts / samples[0].timescale
  // FFmpeg leaves a leading empty edit when video starts after another
  // stream. Keep it for source seeking and audio; output starts at frame 0.
  const edits = video.edits ?? []
  const firstEdit = edits.findIndex(edit => edit.media_time >= 0)
  const edit = edits[firstEdit]
  const leading = edit ? edits.slice(0, firstEdit).reduce((sum, entry) => sum + entry.segment_duration, 0) / video.movie_timescale : 0
  const startTime = Math.max(0, leading + origin - (edit ? edit.media_time / video.timescale : 0))
  const last = samples[samples.length - 1]
  const lastTime = last.cts / last.timescale - origin
  const declaredDuration = video.duration / video.timescale
  return {
    width: video.video.width, height: video.video.height, startTime,
    timestamps: samples.map(sample => sample.cts / sample.timescale - origin),
    endTime: declaredDuration > lastTime ? declaredDuration : lastTime + last.duration / last.timescale,
  }
}
