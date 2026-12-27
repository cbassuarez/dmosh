import type { FFmpeg } from '@ffmpeg/ffmpeg'
import { getFFmpeg, onFfmpegLog } from './ffmpeg'
import { resolveCodecCompression } from './codecCompression'
import { BT709_ARGS, execChecked, x264Preset, fitVideoFilter, prepareMoshSource, restoreSourceAudio, validateTrim, type ClipTrim } from './mediaPreparation'
import { parseAvi, writeAvi, type AviChunk } from './avi'
import { frameRuns, validateMask, type EffectMask, type FrameInterval } from './selection'
import { aviVideoLayout, COMPOSITE_FILES, prepareSelectionComposite, prepareTransitionReference, type CompositeInputs } from './selectionComposite'
import { inspectFrameTimeline, type FrameTimeline } from './frameTimeline'
import { FRAME_ORDINAL_ARGS, FRAME_ORDINAL_FILTER, sectionTiming, sectionVideoArgs } from './sectionTiming'
import { motionExtractionGraph, motionOffsetFrames } from './motionExtraction'
import { attachComparisonNote, attachRenderReference } from './renderArtifacts'
import { cachedTranscode, storeTranscode, transcodeKey } from './transcodeCache'
import {
  bloom,
  bloomBurst,
  stutter,
  shuffle,
  sortByMotion,
  reverse,
  transition,
  applyWindowed,
  type Range,
  type DropTargets,
} from './ops'

export type { Range } from './ops'
export type { ClipTrim } from './mediaPreparation'

export type MoshEffect =
  | 'bloom'
  | 'bloomBurst'
  | 'stutter'
  | 'shuffle'
  | 'sort'
  | 'reverse'
  | 'transition'
  | 'flow' // GPU optical-flow smear; routed to webcodecs.ts, not this wasm engine
  | 'motionExtraction'

export interface MoshOptions {
  effect: MoshEffect
  /** 0..1. Drives keyframe-drop probability, repeat density, or scramble amount. */
  intensity?: number
  /** Grade the signed Motion lens differences against black. Defaults to gray. */
  motionBlackBackground?: boolean
  /** MPEG-4 compression (integer qscale4..9), independent of effect amount. Omit for legacy amount-linked encoding. */
  compression?: number
  /** Cap the longest edge during transcode (keeps ffmpeg.wasm fast + in memory). */
  maxDimension?: number
  /** Mux the source clip's audio back into the result. */
  keepAudio?: boolean
  /** Seed for the randomized effects, so users can roll variations. */
  seed?: number
  /** Mosh only this fractional window of the clip (single-clip effects). */
  range?: Range
  /** Optional exact [In, Out) interval of selected input frames. */
  frameRange?: FrameInterval
  /** Export only [In, Out), independently of which frames receive the effect. */
  trimToFrameRange?: boolean
  /** One source-coordinate spatial mask; composited into actual output pixels. */
  mask?: EffectMask
  /** Strip I-frames (bloom/transition). Defaults true. */
  dropI?: boolean
  /** Strip P-frames (bloom/transition). Defaults false. */
  dropP?: boolean
  /** Explicit repeat count per hit for stutter (else derived from intensity). */
  repeat?: number
  /** Selected source section in seconds. Range remains relative to this section. */
  trim?: ClipTrim
  /** Automatic preview; desktop previews must not consume a trial render. */
  preview?: boolean
  /** Session-only matched clean reference for the comparison viewer. */
  comparison?: boolean
}

export type MoshProgress = (ratio: number, phase: string) => void

const DEFAULTS = { intensity: 0.8, maxDimension: 960, seed: 0x6d6f7368 }

/** Effects that don't take an amount (the UI hides the slider for these). */
export const EFFECTS_WITHOUT_INTENSITY: ReadonlySet<MoshEffect> = new Set(['sort', 'reverse'])

// Per-effect GOP. The single-clip melts want one keyframe + a long predicted run
// (so duplicated/redirected motion accumulates with no resets); transition wants
// periodic keyframes in B so the Bleed control has something to span.
const GOP: Record<MoshEffect, number> = {
  bloom: 9999,
  bloomBurst: 9999,
  stutter: 9999,
  shuffle: 9999,
  sort: 9999,
  reverse: 9999,
  transition: 30,
  flow: 12, // unused (flow runs on the GPU engine), present to satisfy the map
  motionExtraction: 1,
}

/** Explicit compression decouples the codec from effect amount; old callers retain their original encoding. */
function qscaleFor(intensity: number, compression?: number): number {
  return resolveCodecCompression(intensity, compression)
}

async function fileBytes(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer())
}

function normalizeFilter(w: number, h: number): string {
  return (
    `scale=${w}:${h}:force_original_aspect_ratio=decrease,` +
    `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`
  )
}

async function runExec(
  ff: FFmpeg,
  args: string[],
  onProgress?: (ratio: number) => void,
  expectedFrames?: number,
): Promise<void> {
  if (!expectedFrames || !onProgress) return execChecked(ff, args, onProgress)
  // The intermediate AVI runs at 25 fps and the effect can repeat frames.
  // FFmpeg's duration ratio compares two different clocks in both passes.
  let last = 0
  const off = onFfmpegLog(line => {
    const match = /^\s*frame=\s*(\d+)\b/.exec(line)
    if (!match) return
    const frame = Number(match[1])
    if (frame <= last || frame > expectedFrames) return
    last = frame
    onProgress(frame / expectedFrames)
  })
  try { await execChecked(ff, args) } finally { off() }
}

/**
 * Transcode a source file to MPEG-4/AVI and return its parsed frame chunks.
 * The input file is left in ffmpeg's FS (under `inName`) so audio can be muxed
 * back later; the caller cleans it up.
 */
async function transcodeToChunks(
  ff: FFmpeg,
  file: File,
  inName: string,
  outName: string,
  vfilter: string,
  gop: number,
  qscale: number,
  onProgress?: (ratio: number) => void,
  { ordinalClock = false, motionOffset, motionBlackBackground, expectedFrames }: {
    ordinalClock?: boolean
    motionOffset?: number
    motionBlackBackground?: boolean
    expectedFrames?: number
  } = {},
): Promise<{ head: Uint8Array; chunks: AviChunk[] }> {
  const key = transcodeKey(file, 'effect', vfilter, gop, qscale, ordinalClock, motionOffset ?? null, Boolean(motionBlackBackground))
  const cached = cachedTranscode(key)
  if (cached) { onProgress?.(1); return cached }
  await ff.writeFile(inName, await fileBytes(file))
  const filter = ordinalClock ? `${vfilter},${FRAME_ORDINAL_FILTER}` : vfilter
  // Lower quality (higher qscale) is what makes the mosh read: coarse residuals
  // let the motion vectors dominate so duplicated/redirected motion smears
  // instead of being corrected back. We deliberately avoid -mbd/-mv4/-trellis —
  // those sharpen prediction and sand the grit off the datamosh.
  await runExec(
    ff,
    [
      '-i', inName,
      '-an',
      ...(ordinalClock ? FRAME_ORDINAL_ARGS : []),
      ...(motionOffset === undefined ? [
        '-vf', filter, '-c:v', 'mpeg4',
        '-vtag', 'xvid', // broad decoder compatibility for the moshed AVI
        '-qscale:v', String(qscale),
        '-g', String(gop),
        '-bf', '0', // no B-frames — predictable P-frame behaviour
      ] : [
        '-filter_complex', motionExtractionGraph(filter, motionOffset, motionBlackBackground), '-map', '[motion]',
        '-c:v', 'ffv1', '-level', '1', '-g', '1',
      ]),
      outName,
    ],
    onProgress,
    expectedFrames,
  )
  const avi = (await ff.readFile(outName)) as Uint8Array
  const parsed = parseAvi(avi)
  if (ordinalClock) parsed.chunks = parsed.chunks.filter(frame => frame.data.length > 0)
  storeTranscode(key, parsed)
  return parsed
}

// Container timestamps of one prepared section never change between effects.
const timelines = new WeakMap<Blob, Promise<FrameTimeline>>()
function frameTimeline(file: Blob): Promise<FrameTimeline> {
  let timeline = timelines.get(file)
  if (!timeline) {
    timeline = inspectFrameTimeline(file)
    timeline.catch(() => timelines.delete(file))
    timelines.set(file, timeline)
  }
  return timeline
}

/**
 * Re-encode a moshed AVI to a web-playable MP4. Audio is restored separately
 * after the complete visual duration has been established.
 */
async function encodeToMp4(
  ff: FFmpeg,
  aviBytes: Uint8Array,
  color: 'bt709' | null,
  onProgress?: (ratio: number) => void,
  composite?: CompositeInputs,
  preview = false,
): Promise<Blob> {
  await ff.writeFile('m.avi', aviBytes)
  const videoName = 'out.mp4'
  await runExec(
    ff,
    [
      // AVI does not retain the normalized source's color metadata. Supplying
      // only output tags makes FFmpeg interpret these709YUV samples as601 and
      // convert them again. Restore known input metadata before decoding AVI.
      ...(color ? BT709_ARGS : []),
      '-i', 'm.avi',
      ...(composite?.inputArgs ?? []),
      ...(composite?.filter ? ['-filter_complex', composite.filter, '-map', '[v]'] : []),
      '-c:v', 'libx264',
      // The mosh look is fixed in the AVI; the preset only trades encode
      // speed for file size. Previews take the fastest bake.
      '-preset', x264Preset(preview),
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      ...sectionVideoArgs(composite?.timing),
      '-movflags', '+faststart',
      '-an',
      ...(composite?.filter ? ['-shortest'] : []),
      ...(composite?.filter ? ['-frames:v', String(composite.frameCount)] : []),
      ...(color ? BT709_ARGS : []),
      videoName,
    ],
    onProgress,
    preview && composite?.timing ? composite.frameCount : undefined,
  )

  const out = (await ff.readFile(videoName)) as Uint8Array
  return new Blob([out.slice()], { type: 'video/mp4' })
}

async function cleanup(ff: FFmpeg, names: string[]): Promise<void> {
  await Promise.all(
    names.map(async (n) => {
      try {
        await ff.deleteFile(n)
      } catch {
        /* file may not exist; ignore */
      }
    }),
  )
}

interface ApplyParams {
  intensity: number
  seed: number
  repeat?: number
}

function applySingle(effect: MoshEffect, chunks: AviChunk[], p: ApplyParams): AviChunk[] {
  switch (effect) {
    case 'bloom':
      return bloom(chunks, p.intensity)
    case 'bloomBurst':
      return bloomBurst(chunks, p.intensity)
    case 'stutter':
      return stutter(chunks, p.intensity, p.repeat)
    case 'shuffle':
      return shuffle(chunks, p.intensity, p.seed)
    case 'sort':
      return sortByMotion(chunks)
    case 'reverse':
      return reverse(chunks)
    case 'motionExtraction':
      return chunks // Already composited during the lossless transcode.
    default:
      return chunks
  }
}

/**
 * Datamosh one or two clips entirely in the browser and return an MP4 Blob.
 * `inputs` is a single clip for everything except transition, which takes two.
 */
export async function datamosh(
  inputs: File[],
  options: MoshOptions,
  onProgress?: MoshProgress,
): Promise<Blob> {
  const intensity = options.intensity ?? DEFAULTS.intensity
  const maxDim = options.maxDimension ?? DEFAULTS.maxDimension
  const seed = options.seed ?? DEFAULTS.seed
  const keepAudio = options.keepAudio ?? false
  const wantComparison = Boolean(options.preview || options.comparison)
  const targets: DropTargets = { i: options.dropI ?? true, p: options.dropP ?? false }
  const gop = GOP[options.effect]
  const qscale = qscaleFor(intensity, options.compression)
  if (!inputs[0]) throw new Error('Load a video before rendering.')
  const trim = options.effect === 'transition' ? undefined : validateTrim(options.trim)
  if (options.effect === 'transition' && (options.mask || options.frameRange || options.trimToFrameRange)) throw new Error('Mask and effect frames apply to one clip. Choose a single-clip effect.')
  validateMask(options.mask)
  const ff = await getFFmpeg()

  try {
  if (options.effect === 'transition') {
    if (inputs.length < 2) throw new Error('Transition needs two clips')
    const w = Math.round(maxDim / 2) * 2
    const h = Math.round((maxDim * 9) / 16 / 2) * 2
    const nf = normalizeFilter(w, h)

    // Transition preserves its legacy constant-rate A/B preparation.
    const preparedA = await prepareMoshSource(ff, inputs[0], maxDim, undefined, (r, p) => onProgress?.(r * 0.2, p), false)
    const preparedB = await prepareMoshSource(ff, inputs[1], maxDim, undefined, (r, p) => onProgress?.(0.2 + r * 0.2, p), false)
    onProgress?.(0.4, 'Transcoding clip A')
    const a = await transcodeToChunks(ff, preparedA.file, 'a.in', 'a.avi', nf, gop, qscale, (r) =>
      onProgress?.(0.4 + r * 0.2, 'Transcoding clip A'),
    )
    onProgress?.(0.4, 'Transcoding clip B')
    const b = await transcodeToChunks(ff, preparedB.file, 'b.in', 'b.avi', nf, gop, qscale, (r) =>
      onProgress?.(0.6 + r * 0.2, 'Transcoding clip B'),
    )

    onProgress?.(0.8, 'Moshing')
    // The removal-window control sets the affected leading portion of clip B.
    const output = transition(a.chunks, b.chunks, targets, intensity)
    const moshed = writeAvi(a.head, output)
    const color = preparedA.color === 'bt709' && preparedB.color === 'bt709' ? 'bt709' as const : null
    const clockA = wantComparison ? aviVideoLayout(a.head).rate.split('/').map(Number) : [1, 1]
    const clockB = wantComparison ? aviVideoLayout(b.head).rate.split('/').map(Number) : [1, 1]
    const sameClock = clockA[0] * clockB[1] === clockB[0] * clockA[1]
    const reference = wantComparison && sameClock ? await prepareTransitionReference(ff, [
      { file: preparedA.file, chunks: a.chunks }, { file: preparedB.file, chunks: b.chunks },
    ], output, nf, color, options.preview) : undefined

    onProgress?.(0.82, 'Encoding')
    let blob = await encodeToMp4(
      ff,
      moshed,
      color,
      (r) => onProgress?.(0.82 + r * 0.18, keepAudio ? 'Encoding + audio' : 'Encoding'),
      undefined,
      options.preview,
    )
    if (keepAudio) blob = await restoreSourceAudio(ff, blob, inputs[0], preparedA.hasAudio)
    onProgress?.(1, 'Done')
    return reference ? attachRenderReference(blob, reference) : !sameClock && wantComparison
      ? attachComparisonNote(blob, 'Original comparison unavailable for clips with different frame clocks. Preview timing is unchanged.') : blob
  }

  const prepared = await prepareMoshSource(ff, inputs[0], maxDim, trim, (r, p) => onProgress?.(r * 0.35, p))
  const extractingMotion = options.effect === 'motionExtraction'
  const timedPreview = options.preview && trim && !options.range && !options.mask
  const timeline = options.frameRange || extractingMotion || timedPreview ? await frameTimeline(prepared.file) : undefined
  const interval = options.frameRange ?? (timeline ? { in: 0, out: timeline.timestamps.length } : undefined)
  const preparationPhase = extractingMotion ? 'Extracting motion' : 'Transcoding'
  onProgress?.(0.35, preparationPhase)
  const { head, chunks } = await transcodeToChunks(
    ff,
    prepared.file,
    'in.src',
    'work.avi',
    fitVideoFilter(maxDim),
    gop,
    qscale,
    (r) => onProgress?.(0.35 + r * 0.2, preparationPhase),
    {
      ordinalClock: Boolean(timeline),
      expectedFrames: options.preview ? timeline?.timestamps.length : undefined,
      motionOffset: extractingMotion ? motionOffsetFrames(options.intensity) : undefined,
      motionBlackBackground: options.motionBlackBackground,
    },
  )

  onProgress?.(0.55, extractingMotion ? 'Preparing composite' : 'Moshing')
  if (timeline && timeline.timestamps.length !== chunks.length) throw new Error('Effect frames do not match the decoded source timestamps.')
  const transform = (cs: AviChunk[]) => applySingle(options.effect, cs, { intensity, seed, repeat: options.repeat })
  const runs = interval ? frameRuns(chunks.length, interval, options.trimToFrameRange).map(run => {
    const source = chunks.slice(run.start, run.end)
    const frames = run.affected ? transform(source) : source
    return { ...run, frames, count: frames.length }
  }) : undefined
  const output = runs ? runs.flatMap(run => run.frames) : applyWindowed(transform, chunks, options.range)
  // Keep the original prediction chain before In. Discard the decoded
  // prefix before compositing or writing the final file.
  const decodePrefix = runs?.[0].start ?? 0
  const moshed = writeAvi(head, [...chunks.slice(0, decodePrefix), ...output])
  const composite = options.mask || interval || wantComparison
    ? await prepareSelectionComposite(ff, prepared.file, chunks, output, head, maxDim, prepared.color, {
      mask: options.mask, interval, decodePrefix, preview: options.preview, wantComparison,
      timedOpening: !!timedPreview && trim?.start === 0,
      previewStartTime: options.preview && timeline ? timeline.startTime ?? 0 : undefined,
      timing: timeline && runs ? origins => sectionTiming(timeline, origins, runs) : undefined,
    })
    : undefined

  onProgress?.(0.6, 'Encoding')
  let blob = await encodeToMp4(
    ff,
    moshed,
    prepared.color,
    (r) => onProgress?.(0.6 + r * 0.35, 'Encoding'),
    composite,
    options.preview,
  )
  if (keepAudio) {
    onProgress?.(0.98, 'Keeping audio')
    const timing = composite?.timing
    // Legacy callers can combine a seconds trim with a section-local interval.
    const offset = (trim?.start ?? 0) + (timeline?.startTime ?? 0)
    const spans = timing?.audioSpans.map(span => ({ ...span, start: span.start + offset, end: span.end + offset }))
    blob = await restoreSourceAudio(ff, blob, inputs[0], prepared.hasAudio, trim, timing?.duration, spans)
  }
  onProgress?.(1, 'Done')
  return composite?.reference ? attachRenderReference(blob, composite.reference) : blob
  } finally {
    await cleanup(ff, ['a.in', 'a.avi', 'b.in', 'b.avi', 'in.src', 'work.avi', 'm.avi', 'out.mp4', ...COMPOSITE_FILES])
  }
}
