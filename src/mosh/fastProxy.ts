import { createFile, DataStream, type MP4ArrayBuffer, type MP4Info, type MP4Sample, type MP4VideoTrack } from 'mp4box'
import { ArrayBufferTarget, Muxer } from 'mp4-muxer'
import { MAX_BACKGROUND_BYTES, type PreparedSource } from './mediaPreparation'
import { inspectFrameTimeline, type FrameTimeline } from './frameTimeline'

interface InputTrack extends MP4VideoTrack {
  matrix: Int32Array
  track_width: number
  track_height: number
  edits?: { segment_duration: number; media_time: number; media_rate_integer: number; media_rate_fraction: number }[]
}
type Sample = Pick<MP4Sample, 'cts' | 'is_sync'> & { offset: number; size: number }
type Entry = { colr?: { data: Uint8Array }; pasp?: { hSpacing: number; vSpacing: number }; clap?: unknown; fiel?: unknown }
const identity = [65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824]

function readInput(buffer: MP4ArrayBuffer) {
  const mp4 = createFile()
  let info: (MP4Info & { isFragmented?: boolean }) | undefined
  mp4.onError = () => { throw new Error('Unsupported movie') }
  mp4.onReady = movie => { info = movie }
  buffer.fileStart = 0
  mp4.appendBuffer(buffer)
  mp4.flush()
  if (!info || info.isFragmented || info.videoTracks.length !== 1) return
  const video = info.videoTracks[0] as InputTrack
  const { codec, video: { width: w, height: h }, nb_samples: count, timescale, edits } = video
  if (!/^avc1\.(42|4d|64)/i.test(codec) || !timescale || timescale > 500000 ||
    count < 300 || count > 18000 || Math.max(w, h) <= 360 || w * h > 9_000_000 ||
    w !== video.track_width || h !== video.track_height || !identity.every((value, i) => video.matrix[i] === value)) return
  const entries = mp4.getTrackById(video.id).mdia.minf.stbl.stsd.entries
  const entry = entries[0] as typeof entries[number] & Entry
  if (entries.length !== 1 || !entry.avcC || entry.clap || entry.fiel ||
      (entry.pasp && entry.pasp.hSpacing !== entry.pasp.vSpacing)) return
  // QuickTime nclc and MP4 nclx, explicitly SDR Rec.709 only.
  const color = entry.colr?.data
  if (!color || ![110, 99, 108].every((x, i) => x === color[i]) || ![99, 120].includes(color[3]) ||
    ![0, 1, 0, 1, 0, 1].every((x, i) => x === color[4 + i]) || (color[10] & 128)) return

  // Offset views avoid a second copy of the whole video track.
  const samples = (mp4 as typeof mp4 & { getTrackSamplesInfo(id: number): Sample[] }).getTrackSamplesInfo(video.id)
  if (samples.length !== count || !samples[0].is_sync) return
  const pts = samples.map(s => s.cts).sort((a, b) => a - b)
  const origin = pts[0]
  const edit = edits?.[0]
  const editDuration = edit ? Math.round(edit.segment_duration / video.movie_timescale * timescale) : video.duration
  if (edit ? (edits!.length !== 1 || edit.media_time !== origin || edit.media_rate_integer !== 1 || edit.media_rate_fraction !== 0 ||
      Math.abs(editDuration - video.duration) > Math.ceil(timescale / video.movie_timescale)) : origin !== 0) return
  const micros = (cts: number) => Math.round((cts - origin) * 1e6 / timescale)
  // Retain the video sample's final duration, including sub-movie-tick rounding.
  const time = [...pts, origin + video.duration].map(micros)
  if (time.some((t, i) => !Number.isSafeInteger(t) || (i && t <= time[i - 1]))) return
  const stream = new DataStream(undefined, 0, DataStream.BIG_ENDIAN)
  entry.avcC.write(stream)
  const config = { codec, description: new Uint8Array(stream.buffer, 8), codedWidth: w, codedHeight: h }
  const size = (n: number) => 2 * Math.floor(180 * n / Math.max(w, h))
  return { config, samples, micros, time, timescale, width: size(w), height: size(h), hasAudio: !!info.audioTracks.length }
}

// The short clip is another container for the same encoded packets. Cut on
// display timestamps, never on the decode order of a source containing B frames.
export function openingCount(time: number[], seconds: number) {
  const count = time.findIndex(t => t >= seconds * 1e6)
  return count >= 2 && count <= 150 && count < time.length - 1 ? count : 0
}

interface Opener {
  end: number
  ready: (source: PreparedSource) => void
}

export function matchesProxyClock(timeline: FrameTimeline, time: number[], count: number) {
  return timeline.startTime === 0 && timeline.timestamps.length === count &&
    Math.abs(timeline.endTime * 1e6 - time[count]) <= 1 &&
    timeline.timestamps.every((t, i) => Math.abs(t * 1e6 - time[i]) <= 1)
}

async function previewEncoder(width: number, height: number) {
  const config: VideoEncoderConfig = { codec: 'avc1.42001f', width, height, bitrate: 1_800_000,
    framerate: 60, latencyMode: 'realtime', avc: { format: 'avc' } }
  // The tiny preview encode can otherwise block the player's hardware decoder
  // during startup. Leave decoding accelerated and keep the platform default
  // on devices without a software H.264 encoder.
  const light: VideoEncoderConfig = { ...config, hardwareAcceleration: 'prefer-software' }
  try { if ((await VideoEncoder.isConfigSupported(light)).supported) return light }
  catch { /* Older WebCodecs implementations may reject the hint. */ }
  return config
}

/** Preview only. Any unsupported input, dropped/reordered frame or idle codec
 * leaves the existing FFmpeg preparation path in charge. */
export async function fastProxy(file: File, signal: AbortSignal, onProgress: (ratio: number) => void,
  opener?: Opener): Promise<{ source: PreparedSource; timeline: FrameTimeline } | undefined> {
  signal.throwIfAborted()
  if (typeof VideoDecoder === 'undefined' || typeof VideoEncoder === 'undefined' ||
      file.size > MAX_BACKGROUND_BYTES || !/\.(mov|mp4|m4v)$/i.test(file.name)) return
  return new Promise((resolve, reject) => {
    let decoder: VideoDecoder | undefined, encoder: VideoEncoder | undefined
    let done = false
    let last = performance.now()
    const timer = setInterval(() => { if (performance.now() - last > 10000) fail() }, 1000)
    function finish(result?: { source: PreparedSource; timeline: FrameTimeline }) {
      if (done) return
      done = true
      clearInterval(timer)
      signal.removeEventListener('abort', fail)
      if (decoder && decoder.state !== 'closed') decoder.close()
      if (encoder && encoder.state !== 'closed') encoder.close()
      if (signal.aborted) reject(signal.reason)
      else resolve(result)
    }
    function fail() { finish() }
    signal.addEventListener('abort', fail, { once: true })
    void file.arrayBuffer().then(async buffer => {
      if (done) return
      const input = readInput(buffer as MP4ArrayBuffer)
      if (!input) return fail()
      const { config, samples, width, height, time, timescale, hasAudio, micros } = input
      const encoderConfig = await previewEncoder(width, height)
      if (done) return
      const makeMux = (target: ArrayBufferTarget) => new Muxer({
        target, video: { codec: 'avc', width, height, frameRate: timescale }, fastStart: false,
      })
      const target = new ArrayBufferTarget()
      const mux = makeMux(target)
      const count = opener ? openingCount(time, opener.end) : 0
      const prefix = new ArrayBufferTarget()
      let openingMux = count ? makeMux(prefix) : undefined
      async function publish(output: ArrayBufferTarget, frames: number, short: boolean) {
        const file = new File([output.buffer], short ? 'dmosh-opening.mp4' : 'dmosh-section.mp4', { type: 'video/mp4' })
        const timeline = await inspectFrameTimeline(file)
        if (done || signal.aborted) return
        if (timeline.width !== width || timeline.height !== height || !matchesProxyClock(timeline, time, frames)) {
          if (!short) fail()
          return
        }
        const source: PreparedSource = { file, hasAudio, color: 'bt709' }
        if (short) opener?.ready(source)
        else finish({ source, timeline })
      }
      let sent = 0, decoded = 0, encoded = 0, bytes = 0, reported = 0
      const encode = encoder = new VideoEncoder({
        error: fail,
        output(chunk, meta) {
          if (done) return
          try {
            if (chunk.timestamp !== time[encoded] || (bytes += chunk.byteLength) > 40 * 1024 * 1024) return fail()
            const data = new Uint8Array(chunk.byteLength)
            chunk.copyTo(data)
            mux.addVideoChunkRaw(data, chunk.type, chunk.timestamp, time[encoded + 1] - chunk.timestamp, meta)
            if (openingMux) {
              // An optional short preview must never invalidate the full one.
              try {
                openingMux.addVideoChunkRaw(data, chunk.type, chunk.timestamp, time[encoded + 1] - chunk.timestamp, meta)
                if (encoded + 1 === count) {
                  openingMux.finalize()
                  openingMux = undefined
                  void publish(prefix, count, true).catch(() => {})
                }
              } catch { openingMux = undefined }
            }
            encoded++
            last = performance.now()
            if (last - reported > 80) { onProgress(encoded / samples.length); reported = last }
            feed()
          } catch { fail() }
        },
      })
      encode.configure(encoderConfig)
      const decode = decoder = new VideoDecoder({
        error: fail,
        output(frame) {
          try {
            if (done || frame.timestamp !== time[decoded] || frame.displayWidth !== config.codedWidth ||
              frame.displayHeight !== config.codedHeight || frame.colorSpace.transfer !== 'bt709' ||
              frame.colorSpace.primaries !== 'bt709' || frame.colorSpace.matrix !== 'bt709' || frame.colorSpace.fullRange) return fail()
            encode.encode(frame, { keyFrame: decoded++ % 120 === 0 })
            feed()
          } catch { fail() } finally { frame.close() }
        },
      })
      decode.configure(config)
      function feed() {
        if (done || sent === samples.length) return
        while (sent < samples.length && sent - decoded < 12 && sent - encoded < 24) {
          const s = samples[sent++]
          decode.decode(new EncodedVideoChunk({ data: new Uint8Array(buffer, s.offset, s.size),
            type: s.is_sync ? 'key' : 'delta', timestamp: micros(s.cts) }))
        }
        if (sent === samples.length) void decode.flush().then(() => encode.flush()).then(() => {
          if (done || encoded !== samples.length || decoded !== samples.length) return fail()
          mux.finalize()
          return publish(target, samples.length, false)
        }).catch(fail)
      }
      feed()
    }).catch(fail)
  })
}
