import { createFile, type MP4ArrayBuffer, type MP4Sample } from 'mp4box'

export interface FrameTimeline { timestamps: number[]; endTime: number; width: number; height: number }

/** Container sample CTS/duration, in display order; never average-FPS arithmetic. */
export async function inspectFrameTimeline(blob: Blob): Promise<FrameTimeline> {
  const mp4 = createFile()
  const samples: MP4Sample[] = []
  let width = 0, height = 0, count = 0
  let failure: string | null = null
  mp4.onError = (message) => { failure = String(message) }
  mp4.onReady = info => {
    const track = info.videoTracks[0]
    if (!track) { failure = 'No video track'; return }
    width = track.video.width; height = track.video.height; count = track.nb_samples
    mp4.setExtractionOptions(track.id, null, { nbSamples: Number.POSITIVE_INFINITY })
    mp4.start()
  }
  mp4.onSamples = (_id, _user, batch) => { samples.push(...batch) }
  const bytes = await blob.arrayBuffer() as MP4ArrayBuffer
  bytes.fileStart = 0
  mp4.appendBuffer(bytes)
  mp4.flush()
  if (failure || !count || samples.length !== count) throw new Error(failure ?? 'Could not read every source frame timestamp.')
  samples.sort((a, b) => a.cts / a.timescale - b.cts / b.timescale)
  const origin = samples[0].cts / samples[0].timescale
  return {
    width, height,
    timestamps: samples.map(sample => sample.cts / sample.timescale - origin),
    endTime: Math.max(...samples.map(sample => (sample.cts + sample.duration) / sample.timescale - origin)),
  }
}
