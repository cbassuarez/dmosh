import { invoke, Channel } from '@tauri-apps/api/core'
import type { MoshBackend } from './backend'
import type { MoshOptions } from './datamosh'
import { normalizeCodecCompression } from './codecCompression'
import { MOTION_OFFSET, motionOffsetIntensity } from './motionExtraction'
import { attachComparisonNote, attachRenderReference } from './renderArtifacts'

// Desktop (Tauri) backend: the native Rust engine (dmosh-core) does the heavy
// work with native ffmpeg — no wasm memory ceiling, multithreaded. Clip bytes go
// over the IPC as ArrayBuffers (transferred raw), and the moshed MP4 comes back
// the same way. The Flow effect stays in the webview (GPU/WebCodecs).

interface ProgressMsg {
  progress: number
  phase: string
}

function toRustOptions(o: MoshOptions) {
  return {
    effect: o.effect,
    intensity: o.intensity ?? (o.effect === 'motionExtraction' ? motionOffsetIntensity(MOTION_OFFSET.default) : 0.7),
    motionBlackBackground: o.motionBlackBackground ?? false,
    compression: o.compression === undefined ? null : normalizeCodecCompression(o.compression),
    maxDimension: o.maxDimension ?? 1280,
    keepAudio: o.keepAudio ?? false,
    seed: o.seed ?? 0x6d6f7368,
    range: o.range ? [o.range.start, o.range.end] : null,
    frameRange: o.frameRange ?? null,
    trimToFrameRange: o.trimToFrameRange ?? false,
    mask: o.mask ?? null,
    trim: o.effect === 'transition' ? null : o.trim ?? null,
    dropI: o.dropI ?? true,
    dropP: o.dropP ?? false,
    repeat: o.repeat ?? null,
  }
}

const bytesOf = async (file: File) => new Uint8Array(await file.arrayBuffer())

// Each clip crosses IPC once, as a raw binary body, and the native side keeps
// it with a cache of its effect-independent transcodes. Inside an arguments
// object Tauri would serialize every byte as a JSON number on every preview.
const staged = new WeakMap<File, Promise<string>>()
// ES2021 API; the project's type library targets ES2020.
interface Registry { register(target: object, value: string): void }
const Finalizer = (globalThis as { FinalizationRegistry?: new (cleanup: (value: string) => void) => Registry }).FinalizationRegistry
const release = Finalizer ? new Finalizer((id) => { void invoke('release_source', { id }).catch(() => {}) }) : null

function stage(file: File): Promise<string> {
  let id = staged.get(file)
  if (!id) {
    id = bytesOf(file).then(bytes => invoke<string>('stage_source', bytes))
    id.then(value => release?.register(file, value), () => staged.delete(file))
    staged.set(file, id)
  }
  return id
}

let nextJob = 0

function abortError(): DOMException {
  return new DOMException('Render cancelled', 'AbortError')
}

// Check the staged bytes with the same decoder as desktop exports. A successful
// import keeps its ID for the first preview, without a second IPC transfer.
export async function checkNativeSource(file: File, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw abortError()
  const existing = staged.has(file)
  const pending = stage(file)
  const id = await pending
  try {
    if (signal.aborted) throw abortError()
    await invoke('check_source', { id })
    if (signal.aborted) throw abortError()
  } catch (error) {
    if (!existing && staged.get(file) === pending) {
      staged.delete(file)
      await invoke('release_source', { id }).catch(() => {})
    }
    throw error
  }
}

export const tauriBackend: MoshBackend = {
  id: 'tauri',
  process: async (inputs, options, onProgress, signal) => {
    if (signal?.aborted) throw abortError()
    let opts = options
    if (opts.effect === 'flow') {
      // GPU optical-flow runs in the webview; fall back to native Bloom if the
      // webview lacks WebCodecs/WebGL2.
      const { gpuDatamosh, GpuUnsupportedError } = await import('./webcodecs')
      try {
        return await gpuDatamosh(inputs[0], opts, onProgress)
      } catch (err) {
        if (!(err instanceof GpuUnsupportedError)) throw err
        opts = { ...opts, effect: 'bloom' }
      }
    }

    const channel = new Channel<ProgressMsg>()
    if (onProgress) channel.onmessage = (m) => onProgress(m.progress, m.phase)

    const sourceA = await stage(inputs[0])
    const sourceB = inputs[1] ? await stage(inputs[1]) : null
    if (signal?.aborted) throw abortError()

    const comparison = Boolean(opts.preview || opts.comparison)
    const job = `job-${++nextJob}`
    const cancel = () => { void invoke('cancel_mosh', { job }).catch(() => {}) }
    signal?.addEventListener('abort', cancel, { once: true })
    let out: ArrayBuffer
    try {
      out = await invoke<ArrayBuffer>('mosh', {
        sourceA,
        sourceB,
        job,
        options: toRustOptions(opts),
        preview: opts.preview ?? false,
        comparison,
        onProgress: channel,
      })
    } catch (error) {
      if (signal?.aborted || String(error).includes('render cancelled')) throw abortError()
      throw error
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
    if (signal?.aborted) throw abortError()
    if (!comparison) return new Blob([out], { type: 'video/mp4' })
    const bytes = new Uint8Array(out)
    if (bytes.length < 9 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'DMCP') throw new Error('The desktop app did not return a matched comparison.')
    const length = new DataView(out).getUint32(4, true)
    if (length < 1 || length > bytes.length - 8) throw new Error('The desktop comparison is incomplete.')
    const result = new Blob([bytes.slice(8, 8 + length)], { type: 'video/mp4' })
    if (length === bytes.length - 8) {
      if (opts.effect !== 'transition') throw new Error('The desktop comparison is incomplete.')
      return attachComparisonNote(result, 'Original comparison unavailable for clips with different frame clocks. Preview timing is unchanged.')
    }
    return attachRenderReference(result, new Blob([bytes.slice(8 + length)], { type: 'video/mp4' }))
  },
}
