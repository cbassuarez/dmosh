import type { InferenceSession, Tensor } from 'onnxruntime-web'
import type { EffectMask, MaskPoint } from './selection'
import type { SourceFrames } from './sourceFrames'

/** Meta SAM 2.1 weights (Apache-2.0), video ONNX export by Diffusion Studio. */
export const SUBJECT_MODEL_REVISION = '66673b5db39371b7dd7847f4d3bc0d4f4179b79e'
export const SUBJECT_MODEL_BYTES = 83_165_390
const MODEL_ROOT = `https://huggingface.co/diffusionstudio/sam2.1-tiny-video-onnx-fp16/resolve/${SUBJECT_MODEL_REVISION}/`
const MODEL_FILES = {
  'vision_encoder': '24e9ccf5994be5c8dd93ebe771a4cc4f8bb122d0524555ac3ba4e7141710b133',
  'mask_decoder': '6bc158b0d028777ca2e25203ece0f27429c436de39a5c7fe301b3858d6059789',
  'memory_encoder': '8b2bb6810444cee684ef938b7464c5645653f236014f5497c3db3654818cc7ce',
  'memory_attention': '67c4e4da01bc7f501b88294bb19a8200362915ece04e9d7e367a437658f342c9',
  'pointer_tpos': '3ab5bfce40ed01208301b2d8f596b9c9f7f493dcd7e09ef01ec22e5be3694bd7',
} as const
type ModelName = keyof typeof MODEL_FILES
interface Constants { image_size: number; image_mean: number[]; image_std: number[]; memory_temporal_positional_encoding: number[][] }
interface Memory { index: number; tokens: Float32Array; positions: Float32Array; pointer: Float32Array }
export interface SubjectPrompt extends MaskPoint { label: 0 | 1 }
export interface TrackingProgress { phase: 'model' | 'tracking'; completed: number; total: number; absent?: boolean; uncertain?: boolean }
export interface TrackingOptions { signal?: AbortSignal; onProgress?: (progress: TrackingProgress) => void }

function checkAbort(signal?: AbortSignal) { if (signal?.aborted) throw new DOMException('Tracking cancelled.', 'AbortError') }

export async function subjectTrackingUnavailable(): Promise<string | undefined> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: { has(name: string): boolean } } | null> } }).gpu
  if (!gpu) return 'Subject tracking needs a browser with WebGPU. You can still draw an area.'
  const adapter = await gpu.requestAdapter()
  if (!adapter || !adapter.features.has('shader-f16')) return 'Subject tracking needs WebGPU with 16-bit GPU support. You can still draw an area.'
}

async function modelFile(path: string, signal?: AbortSignal, checksum?: string): Promise<ArrayBuffer> {
  checkAbort(signal)
  const url = MODEL_ROOT + path
  let cache: Cache | undefined
  try { cache = await caches.open(`dmosh-sam2-${SUBJECT_MODEL_REVISION}`) } catch { /* Storage can be blocked. Inference still works. */ }
  let response = await cache?.match(url)
  if (!response) {
    response = await fetch(url, { signal })
    if (!response.ok) throw new Error(`The tracking model could not be downloaded (${response.status}).`)
    try { await cache?.put(url, response.clone()) } catch { /* A full cache is optional. */ }
  }
  const bytes = await response.arrayBuffer()
  checkAbort(signal)
  if (checksum) {
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('')
    if (hash !== checksum) {
      await cache?.delete(url)
      throw new Error('A tracking model file failed its integrity check. Try again to download it again.')
    }
  }
  return bytes
}

/** Source RGB is resized to the model's square input, as in SAM 2's video processor. */
export function prepareSubjectPixels(rgb: Uint8Array, width: number, height: number, size: number, mean: number[], std: number[]): Float32Array {
  if (rgb.length !== width * height * 3) throw new Error('The source image is incomplete.')
  const pixels = new Float32Array(3 * size * size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const sx = Math.max(0, Math.min(width - 1, (x + 0.5) * width / size - 0.5))
    const sy = Math.max(0, Math.min(height - 1, (y + 0.5) * height / size - 0.5))
    const x0 = Math.floor(sx), y0 = Math.floor(sy), x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1)
    const dx = sx - x0, dy = sy - y0
    for (let c = 0; c < 3; c++) {
      const a = rgb[(y0 * width + x0) * 3 + c] * (1 - dx) + rgb[(y0 * width + x1) * 3 + c] * dx
      const b = rgb[(y1 * width + x0) * 3 + c] * (1 - dx) + rgb[(y1 * width + x1) * 3 + c] * dx
      pixels[c * size * size + y * size + x] = ((a * (1 - dy) + b * dy) / 255 - mean[c]) / std[c]
    }
  }
  return pixels
}

export function subjectMaskBytes(logits: Float32Array, grid: number, width: number, height: number, present: boolean): Uint8Array {
  const mask = new Uint8Array(width * height)
  if (!present) return mask
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const sx = Math.max(0, Math.min(grid - 1, (x + 0.5) * grid / width - 0.5))
    const sy = Math.max(0, Math.min(grid - 1, (y + 0.5) * grid / height - 0.5))
    const x0 = Math.floor(sx), y0 = Math.floor(sy), x1 = Math.min(grid - 1, x0 + 1), y1 = Math.min(grid - 1, y0 + 1)
    const dx = sx - x0, dy = sy - y0
    const value = (logits[y0 * grid + x0] * (1 - dx) + logits[y0 * grid + x1] * dx) * (1 - dy)
      + (logits[y1 * grid + x0] * (1 - dx) + logits[y1 * grid + x1] * dx) * dy
    mask[y * width + x] = value > 0 ? 255 : 0
  }
  return mask
}

export function encodeSubjectMask(bytes: Uint8Array): string {
  let binary = ''
  for (let start = 0; start < bytes.length; start += 8192) binary += String.fromCharCode(...bytes.subarray(start, start + 8192))
  return btoa(binary)
}

export interface SubjectObservation { area: number; x: number; y: number }
export function observeSubjectMask(mask: Uint8Array, width: number, height: number): SubjectObservation {
  let area = 0, x = 0, y = 0
  for (let i = 0; i < mask.length; i++) if (mask[i]) { area++; x += (i % width + 0.5) / width; y += (Math.floor(i / width) + 0.5) / height }
  return { area, x: area ? x / area : 0, y: area ? y / area : 0 }
}

/** A tiny, displaced reappearance after absence can be a different object. */
export function uncertainReappearance(current: SubjectObservation, last: SubjectObservation | undefined, afterGap: boolean): boolean {
  return !!last && afterGap && current.area > 0 && current.area < last.area * 0.25 && Math.hypot(current.x - last.x, current.y - last.y) > 0.2
}

function tokens(channels: Float32Array, count: number, dimensions: number): Float32Array {
  const result = new Float32Array(channels.length)
  for (let c = 0; c < dimensions; c++) for (let n = 0; n < count; n++) result[n * dimensions + c] = channels[c * count + n]
  return result
}

/** Full temporal SAM2 inference. Each returned mask belongs to one actual source frame. */
export async function trackSubject(source: SourceFrames, prompts: SubjectPrompt[], options: TrackingOptions = {}): Promise<Extract<EffectMask, { kind: 'subject' }> & { uncertainFrames?: number[] }> {
  const { signal, onProgress } = options
  if (!prompts.some(point => point.label === 1)) throw new Error('Click the subject you want to follow first.')
  if (!source.frames.length) throw new Error('This source section has no frames.')
  const unavailable = await subjectTrackingUnavailable()
  if (unavailable) throw new Error(unavailable)
  checkAbort(signal)
  const ort = await import('onnxruntime-web/webgpu')
  const [{ default: wasm }, { default: mjs }] = await Promise.all([
    import('onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'),
    import('onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'),
  ])
  ort.env.wasm.numThreads = 1
  ort.env.wasm.wasmPaths = { wasm, mjs }
  const constants = JSON.parse(new TextDecoder().decode(await modelFile('constants.json', signal, '67583810f4b80b762285377a5cc1066bbe19cdf8ef7fc87ff6aa78fc79830ef2'))) as Constants
  const sessions = {} as Record<ModelName, InferenceSession>
  const names = Object.keys(MODEL_FILES) as ModelName[]
  const float = (data: Float32Array | number[], shape: number[]) => new ort.Tensor('float32', data instanceof Float32Array ? data : Float32Array.from(data), shape)
  const values = async (tensor: Tensor) => new Float32Array(await tensor.getData() as Float32Array)
  const release = (outputs: Record<string, Tensor>) => { for (const tensor of Object.values(outputs)) tensor.dispose() }
  let seed: Memory | undefined
  const recent: Memory[] = []
  const masks: string[] = []
  const uncertainFrames: number[] = []
  let lastVisible: SubjectObservation | undefined
  let afterGap = false
  try {
    for (let i = 0; i < names.length; i++) {
      onProgress?.({ phase: 'model', completed: i, total: names.length })
      const name = names[i]
      const bytes = await modelFile(`onnx/${name}.onnx`, signal, MODEL_FILES[name])
      sessions[name] = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'] })
      checkAbort(signal)
    }
    const size = constants.image_size, side = size / 16, count = side * side
    const blockSize = count * 64
    for (let index = 0; index < source.frames.length; index++) {
      checkAbort(signal)
      const vision = await sessions.vision_encoder.run({ pixel_values: float(prepareSubjectPixels(source.frames[index], source.width, source.height, size, constants.image_mean, constants.image_std), [1, 3, size, size]) })
      let attended: Record<string, Tensor> | undefined
      let decoded: Record<string, Tensor> | undefined
      try {
        let features = vision.feats2_no_mem
        if (seed) {
          const newest = [...recent].reverse()
          const blocks: { entry: Memory; slot: number }[] = [{ entry: seed, slot: 6 }]
          for (let i = 1; i < 7; i++) blocks.push(newest[i - 1] ? { entry: newest[i - 1], slot: i - 1 } : blocks[1] ?? blocks[0])
          const pointers = [seed, ...newest].slice(0, 16)
          while (pointers.length < 16) pointers.push(pointers[pointers.length - 1])
          const memory = new Float32Array(7 * blockSize + 16 * 256)
          const positions = new Float32Array(memory.length)
          blocks.forEach(({ entry, slot }, i) => {
            memory.set(entry.tokens, i * blockSize)
            const temporal = constants.memory_temporal_positional_encoding[slot]
            for (let n = 0; n < blockSize; n++) positions[i * blockSize + n] = entry.positions[n] + temporal[n % 64]
          })
          const span = Math.max(1, Math.min(source.frames.length, 16) - 1)
          const pointerPositions = await sessions.pointer_tpos.run({ normalized_diffs: float(pointers.map(entry => Math.abs(index - entry.index) / span), [16]) })
          const pointerValues = await values(pointerPositions.pointer_pos)
          pointers.forEach((entry, i) => {
            memory.set(entry.pointer, 7 * blockSize + i * 256)
            for (let token = 0; token < 4; token++) positions.set(pointerValues.subarray(i * 64, (i + 1) * 64), 7 * blockSize + (i * 4 + token) * 64)
          })
          release(pointerPositions)
          attended = await sessions.memory_attention.run({
            current_vision_features: float(tokens(await values(vision.feats2), count, 256), [count, 1, 256]),
            current_vision_position_embeddings: float(tokens(await values(vision.vision_pos_embed), count, 256), [count, 1, 256]),
            memory: float(memory, [7 * count + 64, 1, 64]), memory_pos: float(positions, [7 * count + 64, 1, 64]),
          })
          features = attended.conditioned_feats
        }
        const points = index === 0 ? prompts : [{ x: 0, y: 0, label: -1 }]
        decoded = await sessions.mask_decoder.run({
          feats0: vision.feats0, feats1: vision.feats1, feats2_cond: features,
          input_points: float(points.flatMap(point => [point.x * size, point.y * size]), [1, 1, points.length, 2]),
          input_labels: new ort.Tensor('int32', Int32Array.from(points.map(point => point.label)), [1, 1, points.length]),
        })
        const score = (await values(decoded.object_score_logits))[0]
        const quality = (await values(decoded.iou))[0]
        const mask = subjectMaskBytes(await values(decoded.low_res_mask), 256, source.width, source.height, score > 0)
        if (index === 0 && (score <= 0 || !mask.some(value => value > 0) || quality < 0.5)) throw new Error('The model could not identify that subject. Try a different point or add a background point.')
        const observation = observeSubjectMask(mask, source.width, source.height)
        const uncertain = uncertainReappearance(observation, lastVisible, afterGap)
        if (uncertain) { mask.fill(0); uncertainFrames.push(index); afterGap = true }
        else if (observation.area) { lastVisible = observation; afterGap = false }
        else afterGap = true
        masks.push(encodeSubjectMask(mask))
        const memory = await sessions.memory_encoder.run({ feats2: vision.feats2, high_res_mask: decoded.high_res_mask, object_score_logits: float([score], [1, 1]), binarize: float([index === 0 ? 1 : 0], []) })
        const entry: Memory = { index, tokens: await values(memory.memory_tokens), positions: await values(memory.memory_pos), pointer: await values(decoded.object_pointer) }
        release(memory)
        if (index === 0) seed = entry
        else { recent.push(entry); if (recent.length > 15) recent.shift() }
        onProgress?.({ phase: 'tracking', completed: index + 1, total: source.frames.length, absent: !observation.area, uncertain })
        await new Promise<void>(resolve => setTimeout(resolve, 0))
      } finally {
        release(vision)
        if (attended) release(attended)
        if (decoded) release(decoded)
      }
    }
    checkAbort(signal)
    return { kind: 'subject', width: source.width, height: source.height, frames: masks, ...(uncertainFrames.length ? { uncertainFrames } : {}) }
  } finally { await Promise.allSettled(Object.values(sessions).map(session => session.release())) }
}
