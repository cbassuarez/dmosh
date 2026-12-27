import type { FFmpeg } from '@ffmpeg/ffmpeg'
import { parseAvi, writeAvi, type AviChunk } from './avi'
import { inspectFrameTimeline } from './frameTimeline'
import { BT709_ARGS, execChecked, fitVideoFilter, intraArgs, x264Preset } from './mediaPreparation'
import { cachedTranscode, storeTranscode, transcodeKey } from './transcodeCache'
import { frameIsAffected, rasterizeMask, validateMask, type EffectMask, type FrameInterval } from './selection'
import { FRAME_ORDINAL_ARGS, FRAME_ORDINAL_FILTER, matchesPacketTiming, packetTimingArgs, repeatedPictureTiming, sectionVideoArgs, type sectionTiming } from './sectionTiming'

/** Read the actual stream clock, rather than assuming 24/30fps. */
export function aviVideoLayout(head: Uint8Array): { width: number; height: number; rate: string } {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
  let width = 0, height = 0, rate = ''
  for (let i = 0; i + 40 < head.length; i++) {
    const tag = String.fromCharCode(...head.subarray(i, i + 4))
    if (tag === 'strh' && String.fromCharCode(...head.subarray(i + 8, i + 12)) === 'vids') {
      const scale = view.getUint32(i + 28, true), numerator = view.getUint32(i + 32, true)
      if (scale && numerator) rate = `${numerator}/${scale}`
    }
    if (tag === 'strf' && view.getUint32(i + 8, true) >= 40) {
      width = Math.abs(view.getInt32(i + 12, true)); height = Math.abs(view.getInt32(i + 16, true))
    }
  }
  if (!rate || !width || !height) throw new Error('Could not establish the prepared video frame clock.')
  return { width, height, rate }
}

export function outputGate(origins: number[], interval?: FrameInterval): string {
  if (!interval) return '1'
  const spans: string[] = []
  for (let start = 0; start < origins.length;) {
    if (!frameIsAffected(origins[start], interval)) { start++; continue }
    let end = start + 1
    while (end < origins.length && frameIsAffected(origins[end], interval)) end++
    spans.push(`between(n,${start},${end - 1})`)
    start = end
  }
  return spans.join('+') || '0'
}

export interface CompositeInputs {
  reference?: Blob
  frameCount: number
  inputArgs: string[]
  filter: string | undefined
  timing?: ReturnType<typeof sectionTiming>
}

interface SelectionCompositeOptions {
  mask?: EffectMask
  interval?: FrameInterval
  decodePrefix: number
  wantComparison: boolean
  preview?: boolean
  timedOpening?: boolean
  previewStartTime?: number
  timing?: (origins: number[]) => ReturnType<typeof sectionTiming>
}

/**
 * Each output picture's clean background follows that picture's INPUT origin.
 * Duplicates freeze it, reorder moves it, and removed frames omit it. FFV1's
 * independent lossless pictures can be rearranged without decoder dependencies.
 */
export async function prepareSelectionComposite(
  ff: FFmpeg, prepared: File, input: AviChunk[], output: AviChunk[], head: Uint8Array,
  maxDimension: number, color: 'bt709' | null, options: SelectionCompositeOptions,
): Promise<CompositeInputs> {
  const { mask, interval, decodePrefix } = options
  const layout = aviVideoLayout(head)
  const byIdentity = new Map(input.map((frame, index) => [frame, index]))
  const origins = output.map(frame => {
    const origin = byIdentity.get(frame)
    if (origin === undefined) throw new Error('An effect produced a frame without a source timestamp.')
    return origin
  })
  const timing = options.timing?.(origins)
  validateMask(mask, input.length)
  // Whole-frame effects already contain every output pixel. Keep their original
  // frame mapping for VFR and audio, but avoid building a clean AVI and white mask.
  const wholeFrame = !mask && !decodePrefix
    && (!interval || (interval.in === 0 && interval.out === input.length && !interval.invert))
  const direct = { frameCount: output.length, inputArgs: [], filter: undefined, timing }
  if (wholeFrame && !options.wantComparison) return direct
  if (wholeFrame && options.previewStartTime === 0 && output.length === input.length && origins.every((origin, i) => origin === i)) {
    return { ...direct, reference: prepared }
  }
  if (options.preview && (input.length >= 300 || options.timedOpening) && wholeFrame && options.previewStartTime === 0 && timing) {
    const held = repeatedPictureTiming(input.length, origins, timing)
    if (held) {
      // The proxy is already H.264 in display order. Remux its clean pictures
      // without decoding each duplicate. The effect keeps its original clock.
      await ff.writeFile('clean-source.mp4', new Uint8Array(await prepared.arrayBuffer()))
      try {
        await execChecked(ff, ['-i', 'clean-source.mp4', '-an', '-c:v', 'copy', ...packetTimingArgs(held), '-movflags', '+faststart', 'clean-reference.mp4'])
        const reference = new Blob([(await ff.readFile('clean-reference.mp4') as Uint8Array).slice()], { type: 'video/mp4' })
        if (matchesPacketTiming(await inspectFrameTimeline(reference), held)) return { ...direct, reference }
      } catch (error) {
        // Leave worker recovery and cancellation to the owning job. Ordinary
        // remux failures fall through to the established frame-by-frame path.
        if (/memory access out of bounds|terminate|abort/i.test(String(error))) throw error
      }
      try { await ff.deleteFile('clean-reference.mp4') } catch { /* There may be no partial output. */ }
    }
  }
  const cleanFilter = [fitVideoFilter(maxDimension), ...(timing ? [FRAME_ORDINAL_FILTER] : [])].join(',')
  // The clean source is identical for every effect; only its mapping differs.
  const cleanKey = transcodeKey(prepared, 'clean', cleanFilter, Boolean(timing), Boolean(options.preview))
  let clean = cachedTranscode(cleanKey)
  if (!clean) {
    await ff.writeFile('clean-source.mp4', new Uint8Array(await prepared.arrayBuffer()))
    await execChecked(ff, ['-i', 'clean-source.mp4', '-an', '-vf', cleanFilter, ...(timing ? FRAME_ORDINAL_ARGS : []), ...intraArgs(options.preview), 'clean-input.avi'])
    const parsed = parseAvi(await ff.readFile('clean-input.avi') as Uint8Array)
    if (timing) parsed.chunks = parsed.chunks.filter(frame => frame.data.length > 0)
    storeTranscode(cleanKey, parsed)
    clean = parsed
  }
  const cleanChunks = clean.chunks
  const cleanLayout = aviVideoLayout(clean.head)
  const [rate, scale] = layout.rate.split('/').map(Number)
  const [cleanRate, cleanScale] = cleanLayout.rate.split('/').map(Number)
  if (clean.chunks.length !== input.length || cleanLayout.width !== layout.width || cleanLayout.height !== layout.height || rate * cleanScale !== cleanRate * scale) throw new Error('Clean and effect frames do not share the same input timeline.')
  await ff.writeFile('clean-mapped.avi', writeAvi(clean.head, origins.map(index => cleanChunks[index])))
  // A mask or section needs the clean pixels for the merge, but only the
  // comparison viewer needs a second encoded MP4.
  let reference: Blob | undefined
  if (options.wantComparison) {
    await execChecked(ff, [...(color ? BT709_ARGS : []), '-i', 'clean-mapped.avi', '-c:v', 'libx264', '-preset', x264Preset(options.preview), '-crf', '20', '-pix_fmt', 'yuv420p', ...sectionVideoArgs(timing), '-an', ...(color ? BT709_ARGS : []), '-movflags', '+faststart', 'clean-reference.mp4'])
    reference = new Blob([(await ff.readFile('clean-reference.mp4') as Uint8Array).slice()], { type: 'video/mp4' })
  }
  if (wholeFrame) return { ...direct, reference }

  let maskArgs: string[]
  if (mask?.kind === 'subject') {
    // Encode masks once before repetitions/reordering, avoiding an expanded raw
    // N×duration multiplier in WASM memory. Every FFV1 frame is independent.
    const frameBytes = mask.width * mask.height
    if (frameBytes * input.length > 128 * 1024 * 1024) throw new Error('This tracked section is too long for browser memory. Choose a shorter Section.')
    const raw = new Uint8Array(frameBytes * input.length)
    input.forEach((_, index) => raw.set(rasterizeMask(mask, mask.width, mask.height, index), index * frameBytes))
    await ff.writeFile('selection-mask.raw', raw)
    await execChecked(ff, ['-f', 'rawvideo', '-pixel_format', 'gray', '-video_size', `${mask.width}x${mask.height}`, '-framerate', layout.rate, '-i', 'selection-mask.raw', '-c:v', 'ffv1', '-g', '1', 'selection-masks.avi'])
    const masks = parseAvi(await ff.readFile('selection-masks.avi') as Uint8Array)
    if (masks.chunks.length !== input.length) throw new Error('Tracked masks do not match the input frames.')
    await ff.writeFile('selection-mapped.avi', writeAvi(masks.head, origins.map(index => masks.chunks[index])))
    maskArgs = ['-i', 'selection-mapped.avi']
  } else {
    const header = new TextEncoder().encode(`P5\n${layout.width} ${layout.height}\n255\n`)
    const gray = rasterizeMask(mask, layout.width, layout.height, 0)
    const pgm = new Uint8Array(header.length + gray.length)
    pgm.set(header); pgm.set(gray, header.length)
    await ff.writeFile('selection-mask.pgm', pgm)
    maskArgs = ['-loop', '1', '-framerate', layout.rate, '-i', 'selection-mask.pgm']
  }
  return {
    reference,
    timing,
    frameCount: output.length,
    inputArgs: [...(color ? BT709_ARGS : []), '-i', 'clean-mapped.avi', ...maskArgs],
    // Duplicate grayscale into all YUV planes: gray→YUV conversion would put
    // 128 into chroma mask planes and leak half the effect outside the mask.
    filter: `[1:v]format=yuv420p[clean];[0:v]${decodePrefix ? `trim=start_frame=${decodePrefix},setpts=PTS-STARTPTS,` : ''}format=yuv420p[effect];[2:v]scale=${layout.width}:${layout.height}:flags=neighbor,format=gray,split=3[my][mu][mv];[mu]scale=${layout.width / 2}:${layout.height / 2}:flags=neighbor[muc];[mv]scale=${layout.width / 2}:${layout.height / 2}:flags=neighbor[mvc];[my][muc][mvc]mergeplanes=0x001020:yuv420p[alpha];[clean][effect][alpha]maskedmerge=enable='${outputGate(origins, interval)}'[v]`,
  }
}

/** Two-source reference follows the transition's retained frames and A's clock. */
export async function prepareTransitionReference(
  ff: FFmpeg, sources: { file: File; chunks: AviChunk[] }[], output: AviChunk[],
  filter: string, color: 'bt709' | null, preview = false,
): Promise<Blob> {
  const corresponding = new Map<AviChunk, AviChunk>()
  let cleanHead: Uint8Array | undefined
  for (let index = 0; index < sources.length; index++) {
    const source = sources[index]
    await ff.writeFile(`transition-clean${index}.in`, new Uint8Array(await source.file.arrayBuffer()))
    await execChecked(ff, ['-i', `transition-clean${index}.in`, '-an', '-vf', filter, ...intraArgs(preview), `transition-clean${index}.avi`])
    const clean = parseAvi(await ff.readFile(`transition-clean${index}.avi`) as Uint8Array)
    if (clean.chunks.length !== source.chunks.length) throw new Error('Transition reference does not match the input frames.')
    cleanHead ??= clean.head
    source.chunks.forEach((chunk, n) => corresponding.set(chunk, clean.chunks[n]))
  }
  await ff.writeFile('clean-mapped.avi', writeAvi(cleanHead!, output.map(chunk => {
    const clean = corresponding.get(chunk)
    if (!clean) throw new Error('Transition frame has no source reference.')
    return clean
  })))
  await execChecked(ff, [...(color ? BT709_ARGS : []), '-i', 'clean-mapped.avi', '-c:v', 'libx264', '-preset', x264Preset(preview), '-crf', '20', '-pix_fmt', 'yuv420p', '-an', ...(color ? BT709_ARGS : []), '-movflags', '+faststart', 'clean-reference.mp4'])
  return new Blob([(await ff.readFile('clean-reference.mp4') as Uint8Array).slice()], { type: 'video/mp4' })
}

export const COMPOSITE_FILES = ['clean-source.mp4', 'clean-input.avi', 'clean-mapped.avi', 'clean-reference.mp4', 'selection-mask.raw', 'selection-masks.avi', 'selection-mapped.avi', 'selection-mask.pgm', 'transition-clean0.in', 'transition-clean1.in', 'transition-clean0.avi', 'transition-clean1.avi']
