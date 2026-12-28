/// <reference types="@webgpu/types" />
import shader from './previewScale.wgsl?raw'

export interface PreviewScaler {
  resize: (frame: VideoFrame) => Promise<VideoFrame>
  close: () => void
}

export function canScale(w: number, h: number, width: number, height: number, frames: number) {
  // Limit the shader's work per output pixel. Small/short videos rarely
  // recover the cost of device startup and the first-frame validation.
  return frames >= 900 && w * h >= 2_000_000 && w * h <= 9_000_000 && w * h * frames >= 4_000_000_000 &&
    [w, h, width, height].every(n => Number.isInteger(n) && n >= 2 && n % 2 === 0) &&
    w >= width * 3 && h >= height * 3 && w <= width * 12 && h <= height * 12
}

function nativeFrame(frame: VideoFrame) {
  return frame.format === 'NV12' && frame.visibleRect?.width === frame.displayWidth &&
    frame.visibleRect.height === frame.displayHeight
}

export function nv12Layout(width: number, height: number) {
  const stride = Math.ceil(width / 4) * 4
  return { size: stride * height * 1.5, layout: [{ stride, offset: 0 }, { stride, offset: stride * height }] }
}

// Sample the original planes once. Test actual decoder surfaces, since a
// synthetic VideoFrame can take a different color path on the same device.
export function chooseCurve(input: Uint8Array, planes: PlaneLayout[], w: number, h: number,
  width: number, height: number, candidates: Uint8Array[]) {
  const dx = Math.floor(w * 65536 / width), dy = Math.floor(h * 65536 / height)
  const { layout } = nv12Layout(width, height)
  const errors = candidates.map(() => 0)
  let count = 0
  for (let plane = 0; plane < 2; plane++) {
    const step = plane + 1
    const source = planes[plane], target = layout[plane]
    const cols = width / step, rows = height / step
    for (let y = 0; y < rows; y += Math.ceil(rows / 32)) {
      const top = (y * dy) >>> 16, bottom = ((y + 1) * dy) >>> 16
      for (let x = 0; x < cols; x += Math.ceil(cols / 48)) {
        const left = (x * dx) >>> 16, right = ((x + 1) * dx) >>> 16
        const scale = Math.floor(65536 / ((bottom - top) * (right - left)))
        for (let channel = 0; channel < step; channel++) {
          let total = 0
          for (let j = top; j < bottom; j++) {
            const base = source.offset + j * source.stride + channel
            for (let i = left; i < right; i++) total += input[base + step * i]
          }
          const expected = (total * scale) >>> 16
          const offset = target.offset + y * target.stride + x * step + channel
          for (let i = 0; i < candidates.length; i++) errors[i] += Math.abs(candidates[i][offset] - expected)
          count++
        }
      }
    }
  }
  // A black lead-in, an unsupported transfer curve or a broken texture import
  // is insufficient evidence to change how the rest of this clip is scaled.
  if (errors.some(e => !Number.isFinite(e))) return
  const best = Math.min(...errors)
  const winner = errors.indexOf(best)
  if (best > count * .25 || errors.some((e, i) => i !== winner && e - best < count * .04)) return
  return winner
}

async function calibrate(device: GPUDevice, source: VideoFrame, width: number, height: number): Promise<PreviewScaler> {
  const { displayWidth: sourceWidth, displayHeight: sourceHeight } = source
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto', compute: {
      module: device.createShaderModule({ code: shader }), entryPoint: 'main',
      constants: { sourceWidth, sourceHeight, width, height },
    },
  })
  const sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' })
  const { size, layout } = nv12Layout(width, height)
  const output = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC })
  const curve = device.createBuffer({ size: 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const setCurve = (index: number) => device.queue.writeBuffer(curve, 0, new Uint32Array([index]))
  const pool: GPUBuffer[] = []
  let failed = false
  device.addEventListener('uncapturederror', () => { failed = true })
  void device.lost.then(() => { failed = true })

  // Submit while the source is open. Each job gets its own readback buffer.
  // The WebCodecs feed bounds outstanding frames and reuses these buffers.
  async function draw(frame: VideoFrame) {
    if (failed || !nativeFrame(frame)) throw new Error('Preview device unavailable')
    const read = pool.pop() ?? device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    device.pushErrorScope('validation')
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: device.importExternalTexture({ source: frame }) },
      { binding: 1, resource: sampler },
      { binding: 2, resource: { buffer: output } },
      { binding: 3, resource: { buffer: curve } },
    ] })
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginComputePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, group)
    pass.dispatchWorkgroups(Math.ceil(width / 32), Math.ceil(height / 16))
    pass.end()
    encoder.copyBufferToBuffer(output, 0, read, 0, size)
    device.queue.submit([encoder.finish()])
    const [error] = await Promise.all([device.popErrorScope(), read.mapAsync(GPUMapMode.READ)])
    if (failed || error) throw new Error('Invalid preview frame')
    return read
  }

  // Some drivers change the transfer function during import. Verify the
  // original values, the 1.961 power curve and Rec.709 against decoded YUV.
  const input = new Uint8Array(source.allocationSize())
  const [planes, ...samples] = await Promise.all([source.copyTo(input), ...[0, 1, 2].map(index => {
    setCurve(index)
    return draw(source)
  })])
  const match = chooseCurve(input, planes, sourceWidth, sourceHeight, width, height,
    samples.map(read => new Uint8Array(read.getMappedRange())))
  for (const read of samples) { read.unmap(); pool.push(read) }
  if (match === undefined) throw new Error('Unverified preview color')
  setCurve(match)
  return {
    close: () => device.destroy(),
    async resize(frame) {
      const timestamp = frame.timestamp
      const read = await draw(frame)
      try {
        return new VideoFrame(read.getMappedRange(), {
          timestamp, codedWidth: width, codedHeight: height, format: 'NV12', layout,
          colorSpace: { primaries: 'bt709', matrix: 'bt709', transfer: 'bt709', fullRange: false },
        })
      } finally {
        read.unmap()
        pool.push(read)
      }
    },
  }
}

// A slow adapter or driver must never hold up the opening. Dispose of devices
// that arrive after the deadline as well as those that fail the first check.
export async function previewScaler(frame: VideoFrame, width: number, height: number, signal: AbortSignal) {
  if (signal.aborted || !navigator.gpu || !nativeFrame(frame) || navigator.hardwareConcurrency < 4 ||
      ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) < 4) return
  let device: GPUDevice | undefined
  let stopped = false
  let stop!: () => void
  const timeout = new Promise<undefined>(resolve => { stop = () => resolve(undefined) })
  const timer = setTimeout(stop, 900)
  signal.addEventListener('abort', stop, { once: true })
  const start = async () => {
    const adapter = await navigator.gpu.requestAdapter()
    if (!adapter || adapter.info?.isFallbackAdapter || stopped) return
    device = await adapter.requestDevice()
    if (stopped) { device.destroy(); return }
    return calibrate(device, frame, width, height)
  }
  try {
    const scaler = await Promise.race([start().catch(() => undefined), timeout])
    if (!scaler) device?.destroy()
    return scaler
  } finally {
    stopped = true
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}
