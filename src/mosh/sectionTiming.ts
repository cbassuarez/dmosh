import type { FrameTimeline } from './frameTimeline'
import type { FrameRun } from './selection'

const CLOCK = 1_000_000
export const FRAME_ORDINAL_FILTER = 'settb=1/25,setpts=N'
export const FRAME_ORDINAL_ARGS = ['-vsync', '0', '-enc_time_base', '1:25']

export interface AudioSpan {
  start: number
  end: number
  duration: number
}

/** Repeated or moved pictures carry their source duration to the new position. */
export function sectionTiming(timeline: FrameTimeline, origins: number[], runs: (FrameRun & { count: number })[]) {
  const ticks = [...timeline.timestamps, timeline.endTime].map(time => Math.round(time * CLOCK))
  const durations = origins.map(origin => ticks[origin + 1] - ticks[origin])
  let cursor = 0
  const starts = durations.map(duration => {
    if (!(duration > 0)) throw new Error('The source contains invalid frame timestamps.')
    const start = cursor
    cursor += duration
    return start
  })
  let outputIndex = 0
  const audioSpans = runs.map(({ start, end, count }) => {
    const outputStart = starts[outputIndex]
    outputIndex += count
    const outputEnd = starts[outputIndex] ?? cursor
    return { start: ticks[start] / CLOCK, end: ticks[end] / CLOCK, duration: (outputEnd - outputStart) / CLOCK }
  })
  return { starts, durations, duration: cursor / CLOCK, audioSpans }
}

/** Use affine runs for constant cadence and a balanced lookup for irregular sections. */
function packetExpression(values: number[]): string {
  const spans: { start: number; expression: string }[] = []
  for (let start = 0; start < values.length;) {
    const step = values[start + 1] === undefined ? 0 : values[start + 1] - values[start]
    let end = start + 1
    while (end < values.length && values[end] === values[start] + step * (end - start)) end++
    spans.push({ start, expression: step ? `${values[start]}+(N-${start})*${step}` : String(values[start]) })
    start = end
  }
  function tree(start: number, end: number): string {
    if (end - start === 1) return spans[start].expression
    const mid = Math.floor((start + end) / 2)
    return `if(lt(N\\,${spans[mid].start})\\,${tree(start, mid)}\\,${tree(mid, end)})`
  }
  return tree(0, spans.length)
}

/** AVI is an ordinal work stream. Restore the source-derived clock after H.264 encoding. */
export function sectionVideoArgs(timing: ReturnType<typeof sectionTiming> | undefined): string[] {
  if (!timing) return []
  return [
    // Cached AVIs can make this the first command on a replacement worker.
    // Pass each frame through once. Otherwise FFmpeg can duplicate frames to
    // fill the microsecond time base before setts restores the source clock.
    '-fps_mode', 'passthrough',
    '-bf', '0', '-enc_time_base', `1:${CLOCK}`, '-video_track_timescale', String(CLOCK),
    '-bsf:v', `setts=ts=${packetExpression(timing.starts)}:duration=${packetExpression(timing.durations)}`,
  ]
}
