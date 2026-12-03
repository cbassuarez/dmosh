import type { FFmpeg } from '@ffmpeg/ffmpeg'
import { getFFmpeg } from './ffmpeg'
import { resolveCodecCompression } from './codecCompression'
import { BT709_ARGS, execChecked, fitVideoFilter, prepareMoshSource, restoreSourceAudio, validateTrim, type ClipTrim } from './mediaPreparation'
import { parseAvi, writeAvi, type AviChunk } from './avi'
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

export interface MoshOptions {
  effect: MoshEffect
  /** 0..1. Drives keyframe-drop probability, repeat density, or scramble amount. */
  intensity?: number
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
): Promise<void> {
  await execChecked(ff, args, onProgress)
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
): Promise<{ head: Uint8Array; chunks: AviChunk[] }> {
  await ff.writeFile(inName, await fileBytes(file))
  // Lower quality (higher qscale) is what makes the mosh read: coarse residuals
  // let the motion vectors dominate so duplicated/redirected motion smears
  // instead of being corrected back. We deliberately avoid -mbd/-mv4/-trellis —
  // those sharpen prediction and sand the grit off the datamosh.
  await runExec(
    ff,
    [
      '-i', inName,
      '-an',
      '-vf', vfilter,
      '-c:v', 'mpeg4',
      '-vtag', 'xvid', // broad decoder compatibility for the moshed AVI
      '-qscale:v', String(qscale),
      '-g', String(gop),
      '-bf', '0', // no B-frames — predictable P-frame behaviour
      outName,
    ],
    onProgress,
  )
  const avi = (await ff.readFile(outName)) as Uint8Array
  return parseAvi(avi)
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
      '-c:v', 'libx264',
      '-preset', 'veryfast', // fast bake — preset doesn't affect the mosh look
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      '-an',
      ...(color ? BT709_ARGS : []),
      videoName,
    ],
    onProgress,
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
  const targets: DropTargets = { i: options.dropI ?? true, p: options.dropP ?? false }
  const gop = GOP[options.effect]
  const qscale = qscaleFor(intensity, options.compression)
  if (!inputs[0]) throw new Error('Load a video before rendering.')
  const trim = options.effect === 'transition' ? undefined : validateTrim(options.trim)
  const ff = await getFFmpeg()

  try {
  if (options.effect === 'transition') {
    if (inputs.length < 2) throw new Error('Transition needs two clips')
    const w = Math.round(maxDim / 2) * 2
    const h = Math.round((maxDim * 9) / 16 / 2) * 2
    const nf = normalizeFilter(w, h)

    const preparedA = await prepareMoshSource(ff, inputs[0], maxDim, undefined, (r, p) => onProgress?.(r * 0.2, p))
    const preparedB = await prepareMoshSource(ff, inputs[1], maxDim, undefined, (r, p) => onProgress?.(0.2 + r * 0.2, p))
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
    const moshed = writeAvi(a.head, transition(a.chunks, b.chunks, targets, intensity))

    onProgress?.(0.82, 'Encoding')
    let blob = await encodeToMp4(
      ff,
      moshed,
      preparedA.color === 'bt709' && preparedB.color === 'bt709' ? 'bt709' : null,
      (r) => onProgress?.(0.82 + r * 0.18, keepAudio ? 'Encoding + audio' : 'Encoding'),
    )
    if (keepAudio) blob = await restoreSourceAudio(ff, blob, inputs[0], preparedA.hasAudio)
    onProgress?.(1, 'Done')
    return blob
  }

  const prepared = await prepareMoshSource(ff, inputs[0], maxDim, trim, (r, p) => onProgress?.(r * 0.35, p))
  onProgress?.(0.35, 'Transcoding')
  const { head, chunks } = await transcodeToChunks(
    ff,
    prepared.file,
    'in.src',
    'work.avi',
    fitVideoFilter(maxDim),
    gop,
    qscale,
    (r) => onProgress?.(0.35 + r * 0.2, 'Transcoding'),
  )

  onProgress?.(0.55, 'Moshing')
  const moshed = writeAvi(
    head,
    applyWindowed(
      (cs) => applySingle(options.effect, cs, { intensity, seed, repeat: options.repeat }),
      chunks,
      options.range,
    ),
  )

  onProgress?.(0.6, 'Encoding')
  let blob = await encodeToMp4(
    ff,
    moshed,
    prepared.color,
    (r) => onProgress?.(0.6 + r * 0.35, 'Encoding'),
  )
  if (keepAudio) {
    onProgress?.(0.98, 'Keeping audio')
    blob = await restoreSourceAudio(ff, blob, inputs[0], prepared.hasAudio, trim)
  }
  onProgress?.(1, 'Done')
  return blob
  } finally {
    await cleanup(ff, ['a.in', 'a.avi', 'b.in', 'b.avi', 'in.src', 'work.avi', 'm.avi', 'out.mp4'])
  }
}
