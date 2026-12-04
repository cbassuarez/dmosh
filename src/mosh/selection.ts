/** A half-open interval on the decoded selected-input timeline, before surgery. */
export interface FrameInterval { in: number; out: number; invert?: boolean }
export interface MaskPoint { x: number; y: number }
export type EffectMask =
  | { kind: 'rectangle' | 'ellipse' | 'polygon'; points: MaskPoint[]; invert?: boolean }
  | { kind: 'subject'; width: number; height: number; frames: string[]; invert?: boolean; uncertainFrames?: number[]; clearedFrames?: number[] }

export function validateFrameInterval(interval: FrameInterval | undefined, count: number): FrameInterval | undefined {
  if (!interval) return undefined
  if (!Number.isInteger(interval.in) || !Number.isInteger(interval.out) || interval.in < 0 || interval.out <= interval.in || interval.out > count) {
    throw new Error(`Choose effect frames within 0–${count}; Out must follow In.`)
  }
  return { ...interval }
}

export function frameIsAffected(index: number, interval?: FrameInterval): boolean {
  if (!interval) return true
  const inside = index >= interval.in && index < interval.out
  return interval.invert ? !inside : inside
}

export function validateMask(mask: EffectMask | undefined, frameCount?: number): void {
  if (!mask) return
  if (mask.kind === 'subject') {
    if (!Number.isInteger(mask.width) || !Number.isInteger(mask.height) || mask.width < 1 || mask.height < 1 || mask.width * mask.height > 1024 * 1024 || (frameCount !== undefined && mask.frames.length !== frameCount)) {
      throw new Error('The subject mask does not match this source section. Track it again.')
    }
    return
  }
  if (!['rectangle', 'ellipse', 'polygon'].includes(mask.kind) || mask.points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x > 1 || p.y > 1)) {
    throw new Error('Mask points must be inside the source image.')
  }
  if (mask.kind !== 'polygon' && mask.points.length !== 2) throw new Error('Draw two corners for the mask.')
  if (mask.kind === 'polygon' && mask.points.length > 0 && mask.points.length < 3) throw new Error('A polygon needs at least three points.')
}

function inPolygon(x: number, y: number, points: MaskPoint[]): boolean {
  let inside = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i], b = points[j]
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

export function decodeMaskFrame(mask: Extract<EffectMask, {kind:'subject'}>, index: number): Uint8Array {
  const raw = atob(mask.frames[index] ?? '')
  if (raw.length !== mask.width * mask.height) throw new Error('A tracked mask frame is missing or damaged. Track the subject again.')
  return Uint8Array.from(raw, c => c.charCodeAt(0))
}

/** Pixel centres in normalized SOURCE coordinates, independent of player fit. */
export function rasterizeMask(mask: EffectMask | undefined, width: number, height: number, frame: number): Uint8Array {
  const pixels = new Uint8Array(width * height)
  if (!mask) { pixels.fill(255); return pixels }
  if (mask.kind === 'subject' && (mask.uncertainFrames?.includes(frame) || mask.clearedFrames?.includes(frame))) return pixels
  const subject = mask.kind === 'subject' ? decodeMaskFrame(mask, frame) : null
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = (x + 0.5) / width, v = (y + 0.5) / height
    let alpha = 0
    if (mask.kind === 'subject') {
      alpha = subject![Math.min(mask.height - 1, Math.floor(v * mask.height)) * mask.width + Math.min(mask.width - 1, Math.floor(u * mask.width))]
    } else if (mask.kind === 'polygon') alpha = inPolygon(u, v, mask.points) ? 255 : 0
    else {
      const [a, b] = mask.points
      const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x), top = Math.min(a.y, b.y), bottom = Math.max(a.y, b.y)
      const inside = mask.kind === 'rectangle'
        ? u >= left && u < right && v >= top && v < bottom
        : right > left && bottom > top && ((u - (left + right) / 2) / ((right - left) / 2)) ** 2 + ((v - (top + bottom) / 2) / ((bottom - top) / 2)) ** 2 <= 1
      alpha = inside ? 255 : 0
    }
    pixels[y * width + x] = mask.invert ? 255 - alpha : alpha
  }
  return pixels
}

export interface FrameRun { start: number; end: number; affected: boolean }

/** The export retains a slice of the source. The effect gate is independent. */
export function frameRuns(count: number, interval?: FrameInterval, trimToRange = false): FrameRun[] {
  validateFrameInterval(interval, count)
  if (!interval) return [{ start: 0, end: count, affected: true }]
  const middle = { start: interval.in, end: interval.out, affected: !interval.invert }
  if (trimToRange) return [middle]
  return [
    { start: 0, end: interval.in, affected: !!interval.invert },
    middle,
    { start: interval.out, end: count, affected: !!interval.invert },
  ].filter(({ start, end }) => start < end)
}

/** Split before transformation so input-frame boundaries survive added frames. */
export function transformFrameRuns<T>(frames: T[], interval: FrameInterval | undefined, transform: (run: T[]) => T[]): T[] {
  return frameRuns(frames.length, interval).flatMap(({ start, end, affected }) => {
    const run = frames.slice(start, end)
    return affected ? transform(run) : run
  })
}
