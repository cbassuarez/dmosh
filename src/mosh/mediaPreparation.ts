import type { FFmpeg } from '@ffmpeg/ffmpeg'
import { onFfmpegLog, onFfmpegProgress, waitForRead } from './ffmpeg'
import type { AudioSpan } from './sectionTiming'
import { clearTranscodes } from './transcodeCache'

export interface ClipTrim { start: number; end: number }
export interface PreparedSource {
  file: File
  hasAudio: boolean
  color: 'bt709' | null
}

const MAX_CACHE_BYTES = 40 * 1024 * 1024
const MAX_CACHE_ENTRIES = 2
const CACHE_TTL_MS = 10 * 60 * 1000
export const PREVIEW_MAX_DIMENSION = 360
export const MAX_BACKGROUND_BYTES = 128 * 1024 * 1024
const identities = new WeakMap<File, number>()
let nextIdentity = 0
const cache = new Map<string, { source: PreparedSource; touched: number }>()

export function validateTrim(trim?: ClipTrim): ClipTrim | undefined {
  if (!trim) return undefined
  if (!Number.isFinite(trim.start) || !Number.isFinite(trim.end) || trim.start < 0 || trim.end <= trim.start) {
    throw new Error('Choose a valid In and Out point before rendering.')
  }
  return { start: trim.start, end: trim.end }
}

export function trimInputArgs(trim?: ClipTrim): string[] {
  return trim ? ['-ss', String(trim.start)] : []
}

export function trimDurationArgs(trim?: ClipTrim): string[] {
  return trim ? ['-t', String(trim.end - trim.start)] : []
}

export function fitVideoFilter(max: number): string {
  return `scale=w='min(${max},iw)':h='min(${max},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`
}

/** A real conversion to SDR; metadata is assigned only after this transform. */
export function hdrToSdrFilter(): string {
  return 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p'
}

/** Previews bake with the fastest x264 preset. The datamosh look is fixed in
 * the AVI before this encode, so the preset only trades speed for size. */
export function x264Preset(preview?: boolean): string { return preview ? 'ultrafast' : 'veryfast' }

/** Every picture of a clean intermediate must decode on its own so it can be
 * reordered. Exports keep lossless FFV1; previews use intra-only MPEG-4,
 * which decodes several times faster in ffmpeg.wasm at preview sizes. */
export function intraArgs(preview?: boolean): string[] {
  return preview ? ['-c:v', 'mpeg4', '-q:v', '2', '-g', '1', '-bf', '0'] : ['-c:v', 'ffv1', '-level', '1', '-g', '1']
}

export const BT709_ARGS = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv']

/** FFmpeg resolves failed processes with a nonzero code, rather than rejecting. */
export async function execChecked(ff: FFmpeg, args: string[], onProgress?: (ratio: number) => void): Promise<void> {
  const messages: string[] = []
  const offLog = onFfmpegLog((message) => { messages.push(message); if (messages.length > 12) messages.shift() })
  const offProgress = onProgress ? onFfmpegProgress(ff, onProgress) : null
  try {
    const code = await ff.exec(args)
    if (code !== 0) {
      const detail = messages.filter((m) => /error|invalid|failed|unsupported|no such filter|unable/i.test(m)).slice(-2).join(' ')
      throw new Error(detail || `Video processing failed (FFmpeg ${code}).`)
    }
  } finally { offLog(); offProgress?.() }
}

async function removeFiles(ff: FFmpeg, names: string[]): Promise<void> {
  for (const name of names) {
    try { await ff.deleteFile(name) } catch { /* An unsuccessful process may not create its output. */ }
  }
}

function pruneCache(now: number): void {
  for (const [key, entry] of cache) if (now - entry.touched > CACHE_TTL_MS) cache.delete(key)
  let bytes = [...cache.values()].reduce((sum, entry) => sum + entry.source.file.size, 0)
  while (cache.size > MAX_CACHE_ENTRIES || bytes > MAX_CACHE_BYTES) {
    const first = cache.entries().next().value
    if (!first) break
    bytes -= first[1].source.file.size
    cache.delete(first[0])
  }
}

export function clearPreparedSources(): void { cache.clear(); clearTranscodes() }

function sourceKey(file: File, max: number, trim?: ClipTrim, preserveFrameTiming = true) {
  let identity = identities.get(file)
  if (!identity) { identity = ++nextIdentity; identities.set(file, identity) }
  return JSON.stringify([identity, max, trim?.start ?? 0, trim?.end ?? null, preserveFrameTiming])
}

// A background worker can prepare a whole preview while the main queue
// renders the opening. Never use that low-resolution file for an export.
export function cachePreviewSource(file: File, source: PreparedSource, trim?: ClipTrim) {
  cache.set(sourceKey(file, PREVIEW_MAX_DIMENSION, validateTrim(trim)), { source, touched: Date.now() })
  pruneCache(Date.now())
}

/**
 * Resize and select the source once, before effect-specific MPEG-4 encoding.
 * Cached proxies are bounded, video-only, and live only in this browser session.
 */
export async function prepareMoshSource(
  ff: FFmpeg,
  file: File,
  maxDimension: number,
  rawTrim?: ClipTrim,
  onProgress?: (ratio: number, phase: string) => void,
  preserveFrameTiming = true,
  inspection?: { signal: AbortSignal; activity: () => void },
): Promise<PreparedSource> {
  const trim = validateTrim(rawTrim)
  // Cache each size separately so the first preview pays only for its own
  // scale and HDR conversion. Export always prepares from the original.
  const max = Math.max(2, Math.floor(maxDimension / 2) * 2)
  if (!Number.isFinite(max)) throw new Error('Invalid output dimensions.')
  const key = sourceKey(file, max, trim, preserveFrameTiming)
  pruneCache(Date.now())
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, { ...hit, touched: Date.now() })
    onProgress?.(1, 'Using prepared section')
    return hit.source
  }

  const input = 'prepare-source.in'
  const output = 'prepare-source.mp4'
  try {
    onProgress?.(0, 'Preparing section')
    const bytesIn = inspection ? await waitForRead(file.arrayBuffer(), inspection.signal) : await file.arrayBuffer()
    inspection?.activity()
    await ff.writeFile(input, new Uint8Array(bytesIn))
    inspection?.activity()
    const logs: string[] = []
    const off = onFfmpegLog((message) => logs.push(message))
    try {
      // With no output FFmpeg prints input stream metadata and exits with 1.
      // No media frame needs to be decoded to identify HDR or an audio track.
      await ff.exec(['-i', input])
    } finally { off() }
    inspection?.activity()
    const videoDescription = logs.find((line) => /Stream.*Video:/.test(line)) ?? ''
    const hdr = /arib-std-b67|smpte2084/.test(videoDescription)
    const color = hdr || /bt709/.test(videoDescription) ? 'bt709' as const : null
    const hasAudio = logs.some((line) => /Stream.*Audio:/.test(line))
    const filter = [fitVideoFilter(max), ...(hdr ? [hdrToSdrFilter()] : []), 'format=yuv420p'].join(',')
    await execChecked(ff, [
      ...trimInputArgs(trim), '-i', input, ...trimDurationArgs(trim),
      '-map', '0:v:0', '-an', '-vf', filter,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '16', '-pix_fmt', 'yuv420p',
      ...(preserveFrameTiming ? ['-vsync', '0', '-enc_time_base', '-1'] : []),
      ...(color ? BT709_ARGS : []), '-movflags', '+faststart', output,
    ], (ratio) => onProgress?.(ratio, hdr ? 'Preparing SDR section' : 'Preparing section'))
    inspection?.activity()
    const bytes = await ff.readFile(output) as Uint8Array
    const source: PreparedSource = { file: new File([bytes.slice()], 'dmosh-section.mp4', { type: 'video/mp4' }), hasAudio, color }
    cache.set(key, { source, touched: Date.now() })
    pruneCache(Date.now())
    return source
  } finally { await removeFiles(ff, [input, output]) }
}

/** Preserve the entire visual result, including duration added by an effect. */
export async function restoreSourceAudio(
  ff: FFmpeg,
  video: Blob,
  original: File,
  hasAudio: boolean,
  rawTrim?: ClipTrim,
  videoDurationSeconds?: number,
  spans?: AudioSpan[],
): Promise<Blob> {
  if (videoDurationSeconds !== undefined && (!Number.isFinite(videoDurationSeconds) || videoDurationSeconds <= 0)) {
    throw new Error('The rendered video has an invalid duration.')
  }
  if (!hasAudio) return video
  const trim = validateTrim(rawTrim)
  const videoName = 'audio-video.mp4'
  const sourceName = 'audio-source.in'
  const output = 'audio-result.mp4'
  try {
    await ff.writeFile(videoName, new Uint8Array(await video.arrayBuffer()))
    await ff.writeFile(sourceName, new Uint8Array(await original.arrayBuffer()))
    const input = spans ? ['-i', sourceName] : [...trimInputArgs(trim), '-i', sourceName]
    const audio = spans ? sectionAudioArgs(spans) : [
      '-map', '1:a:0', '-af', [
        ...(trim ? [`atrim=duration=${trim.end - trim.start}`] : []),
        'asetpts=PTS-STARTPTS', 'apad',
      ].join(','),
    ]
    await execChecked(ff, [
      '-i', videoName, ...input,
      '-map', '0:v:0', ...audio, '-c:v', 'copy', '-c:a', 'aac', '-shortest',
      // GPU output has a known exact frame duration. Cap AAC interleave/padding
      // at that endpoint rather than extending the container by a few packets.
      ...(videoDurationSeconds !== undefined ? ['-t', String(videoDurationSeconds)] : []),
      '-movflags', '+faststart', output,
    ])
    const bytes = await ff.readFile(output) as Uint8Array
    return new Blob([bytes.slice()], { type: 'video/mp4' })
  } catch (error) {
    throw new Error(`Could not keep the source audio. ${error instanceof Error ? error.message : 'Try rendering again.'}`)
  } finally { await removeFiles(ff, [videoName, sourceName, output]) }
}

function sectionAudioArgs(spans: AudioSpan[]): string[] {
  // Keep source audio order within each run. Only that run is shortened or
  // padded; the next clean run resumes at its own source audio timestamp.
  const inputs = spans.map((_, index) => `[as${index}]`).join('')
  const outputs = spans.map((_, index) => `[ar${index}]`).join('')
  const split = spans.length === 1 ? 'anull' : `asplit=${spans.length}`
  const filters = spans.map(({ start, end, duration }, index) =>
    `[as${index}]atrim=start=${start.toFixed(6)}:end=${end.toFixed(6)},asetpts=PTS-STARTPTS,apad,atrim=duration=${duration.toFixed(6)}[ar${index}]`)
  const join = spans.length === 1 ? `${outputs}anull[a]` : `${outputs}concat=n=${spans.length}:v=0:a=1[a]`
  return ['-filter_complex', [`[1:a:0]aresample=async=1:first_pts=0,apad,${split}${inputs}`, ...filters, join].join(';'), '-map', '[a]']
}
