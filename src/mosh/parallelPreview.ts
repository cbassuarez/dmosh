import type { FFmpeg } from '@ffmpeg/ffmpeg'
import { frameType, parseAvi } from './avi'
import { withPreviewEncoder } from './ffmpeg'
import { inspectFrameTimeline } from './frameTimeline'
import { BT709_ARGS, execChecked, PREVIEW_MAX_DIMENSION, x264Preset } from './mediaPreparation'
import { matchesPacketTiming, packetTimingArgs } from './sectionTiming'
import { aviVideoLayout, type CompositeInputs } from './selectionComposite'

const MAX_BYTES = 32 * 1024 * 1024

/** Keep short clips, filtered composites and memory-constrained devices on
 * the single encoder. Both workers take ownership of their input buffer. */
export function parallelPlan(avi: Uint8Array, composite?: CompositeInputs) {
  if (!composite?.timing || composite.filter || composite.inputArgs.length ||
      composite.frameCount < 1500 || composite.frameCount > 30_000 || avi.byteLength > MAX_BYTES ||
      typeof navigator === 'undefined' || !(navigator.hardwareConcurrency >= 4)) return
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  if (memory === undefined ? navigator.maxTouchPoints > 0 : memory < 4) return
  const { head, chunks } = parseAvi(avi)
  if (chunks.length !== composite.frameCount || frameType(chunks[0].data) !== 'I') return
  const { width, height } = aviVideoLayout(head)
  if (Math.max(width, height) > PREVIEW_MAX_DIMENSION) return
  // Align to ultrafast x264's 250-frame GOP. Give the first encoder a
  // little more work because the second also decodes the first half.
  const split = Math.round(composite.frameCount * 0.53 / 250) * 250
  return { avi: avi.slice(), timing: composite.timing, width, height, split, count: composite.frameCount }
}

type Plan = NonNullable<ReturnType<typeof parallelPlan>>

/** The second worker must decode the whole prediction chain before trimming.
 * Seeking or cutting the AVI at the split would reset the accumulated smear. */
export async function tryParallelPreview(main: FFmpeg, plan: Plan, color: 'bt709' | null, onProgress?: (ratio: number) => void) {
  const tags = color ? BT709_ARGS : []
  const frames = [0, 0]
  async function encode(ff: FFmpeg, part: number, output: string) {
    const expected = part ? plan.count - plan.split : plan.split
    const log = ({ message }: { message: string }) => {
      const match = /^\s*frame=\s*(\d+)\b/.exec(message)
      if (!match) return
      const count = Number(match[1])
      if (count <= frames[part] || count > expected) return
      frames[part] = count
      onProgress?.(0.98 * (frames[0] + frames[1]) / plan.count)
    }
    ff.on('log', log)
    try {
      const result = await ff.exec([
        ...tags, '-i', 'm.avi', ...(part ? ['-vf', `trim=start_frame=${plan.split},setpts=PTS-STARTPTS`] : []),
        '-frames:v', String(expected), '-c:v', 'libx264', '-preset', x264Preset(true), '-crf', '20',
        '-pix_fmt', 'yuv420p', '-fps_mode', 'passthrough', '-bf', '0', '-enc_time_base', '1:25',
        '-an', ...tags, '-fs', String(MAX_BYTES), '-f', 'h264', output,
      ])
      if (result !== 0 || frames[part] !== expected) throw new Error('Incomplete preview segment')
    } finally { ff.off('log', log) }
  }

  async function encodeTail(helper: FFmpeg) {
    // A crashed worker can leave its pending API calls unresolved. Bound
    // inactivity only while the helper is working, independent of the main
    // encoder and subsequent remux. Termination rejects the pending call.
    let timer: ReturnType<typeof setTimeout> | undefined
    function heartbeat() {
      clearTimeout(timer)
      timer = setTimeout(() => helper.terminate(), 20_000)
    }
    helper.on('progress', heartbeat)
    heartbeat()
    try {
      await helper.writeFile('m.avi', plan.avi)
      await encode(helper, 1, 'last.h264')
      const bytes = await helper.readFile('last.h264')
      await helper.deleteFile('m.avi')
      await helper.deleteFile('last.h264')
      return bytes
    } finally {
      clearTimeout(timer)
      helper.off('progress', heartbeat)
    }
  }

  try {
    return await withPreviewEncoder(main, async helper => {
      // Settle both sides before falling back or releasing the shared worker.
      const [first, last] = await Promise.allSettled([
        encode(main, 0, 'first.h264'), encodeTail(helper),
      ])
      if (first.status === 'rejected') throw first.reason
      if (last.status === 'rejected') throw last.reason
      await main.writeFile('last.h264', last.value)
      // Restore every timestamp once, including variable durations and repeats.
      await execChecked(main, ['-f', 'h264', '-i', 'concat:first.h264|last.h264', '-c:v', 'copy',
        ...packetTimingArgs(plan.timing), ...tags, '-movflags', '+faststart', '-an', 'out.mp4'])
      const bytes = await main.readFile('out.mp4') as Uint8Array
      const video = new Blob([bytes], { type: 'video/mp4' })
      const actual = await inspectFrameTimeline(video)
      if (actual.width !== plan.width || actual.height !== plan.height || !matchesPacketTiming(actual, plan.timing)) return
      onProgress?.(1)
      return video
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    if (/memory access out of bounds/i.test(String(error))) throw error
    // The main worker still owns m.avi, ready for a conventional encode.
    return
  } finally {
    await Promise.all(['first.h264', 'last.h264'].map(name => main.deleteFile(name).catch(() => {})))
  }
}
