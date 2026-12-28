import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { ArrayBufferTarget, Muxer } from 'mp4-muxer'
import { createFile, DataStream, type MP4Sample, type MP4VideoTrack } from 'mp4box'

// Keep the sample clock exactly representable on the proxy's 100 kHz timebase.
const cadence = [33330, 46630, 40020, 40020]
const copies = 42

/** Loop an existing closed H.264 sequence, varying its presentation clock only. */
async function longClip() {
  const input = await readFile(new URL('../public/datamosh-transition/clip-a.mp4', import.meta.url))
  const file = createFile()
  const samples: MP4Sample[] = []
  let video!: MP4VideoTrack
  file.onReady = info => {
    video = info.videoTracks[0]
    file.setExtractionOptions(video.id, null, { nbSamples: Infinity })
    file.start()
  }
  file.onSamples = (_, __, batch) => samples.push(...batch)
  file.appendBuffer(Object.assign(Uint8Array.from(input).buffer, { fileStart: 0 }))
  file.flush()
  expect(samples[0].is_sync && samples.every(s => s.cts === s.dts)).toBe(true)
  const stream = new DataStream(undefined, 0, DataStream.BIG_ENDIAN)
  file.getTrackById(video.id).mdia.minf.stbl.stsd.entries[0].avcC!.write(stream)
  const decoderConfig: VideoDecoderConfig = {
    codec: video.codec, description: new Uint8Array(stream.buffer, 8),
    colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false },
  }
  const target = new ArrayBufferTarget()
  const mux = new Muxer({ target, video: { ...video.video, codec: 'avc', frameRate: 100_000 }, fastStart: false })
  let pts = 0
  const count = copies * samples.length
  for (let i = 0; i < count; i++) {
    const sample = samples[i % samples.length]
    const duration = cadence[i % cadence.length]
    mux.addVideoChunkRaw(sample.data, sample.is_sync ? 'key' : 'delta', pts, duration, i ? undefined : { decoderConfig })
    pts += duration
  }
  mux.finalize()
  return { count, buffer: Buffer.from(target.buffer) }
}

test('long 2× Bloom preserves variable frame times across both encoders and recovers from a failed helper', async ({ page, browserName, baseURL }) => {
  test.skip(browserName !== 'chromium', 'Requires Chromium with H.264 WebCodecs')
  const origin = new URL(baseURL!).origin
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await page.goto('/')
  const eligible = await page.evaluate(async () =>
    navigator.hardwareConcurrency >= 4 && ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) >= 4 &&
    typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined' &&
    (await VideoEncoder.isConfigSupported({ codec: 'avc1.42001f', width: 360, height: 202 })).supported)
  test.skip(!eligible, 'Requires H.264 encoding and enough resources for parallel previews')
  await page.getByRole('button', { name: 'Close getting started' }).click()
  const trace = await page.evaluateHandle(() => {
    const commands: string[] = []
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(send, worker, args) {
        const [msg] = args
        if (msg instanceof Uint8Array) commands.push('fragment')
        if (msg?.type === 'EXEC') {
          const argv = msg.data.args
          const output = argv.at(-1)
          // Break only the helper for the next slider edit.
          if (output === 'last.h264' && commands.includes(output)) msg.data.args = ['-i', 'missing.avi', output]
          commands.push(argv.includes('concat:first.h264|last.h264') ? 'joined' : output)
        }
        return Reflect.apply(send, worker, args)
      },
    })
    return commands
  })
  const { count, buffer } = await longClip()
  await page.locator('input[type=file]').first().setInputFiles({ name: 'long-vfr.mp4', mimeType: 'video/mp4', buffer })
  const pair = page.locator('.preview-comparison-stage:not([data-busy]) [data-preview-pair]:not([aria-hidden])')
  const preview = pair.locator('video[aria-label="Preview video"]')
  await expect(preview).toBeVisible({ timeout: 90_000 })
  const commands = await trace.jsonValue()
  expect(commands).toEqual(expect.arrayContaining(['first.h264', 'last.h264']))
  expect(commands.at(-1)).toBe('joined')
  if (await page.evaluate(() => 'Suspending' in WebAssembly && 'promising' in WebAssembly)) {
    expect(commands).toContain('fragment')
  }

  // Read the actual visible blobs. The clean reference holds each original
  // picture once for I-frames and twice for the repeated motion frames.
  await page.addScriptTag({ path: createRequire(import.meta.url).resolve('mp4box') })
  const [reference, effect] = await pair.locator('video').evaluateAll(nodes => Promise.all(nodes.map(async node => {
    const { MP4Box } = window as typeof window & { MP4Box: typeof import('mp4box') }
    const file = MP4Box.createFile()
    const bytes = await (await fetch((node as HTMLVideoElement).currentSrc)).arrayBuffer()
    let track!: MP4VideoTrack
    file.onReady = info => { track = info.videoTracks[0] }
    file.appendBuffer(Object.assign(bytes, { fileStart: 0 }))
    file.flush()
    const samples = (file as typeof file & { getTrackSamplesInfo(id: number): MP4Sample[] }).getTrackSamplesInfo(track.id)
    return { clock: samples.map(s => [s.cts, s.duration]), scale: track.timescale, end: track.duration }
  })))
  expect([reference.scale, effect.scale]).toEqual([1_000_000, 1_000_000])
  expect(reference.clock).toHaveLength(count)
  const expected = reference.clock.flatMap(([start, held], i) => {
    const step = cadence[i % cadence.length]
    if (held === step) return [[start, step]]
    if (held !== 2 * step) throw new Error(`Unexpected reference hold at frame ${i}: ${held}`)
    return [[start, step], [start + step, step]]
  })
  expect(expected.length).toBeGreaterThan(count)
  expect(effect.clock).toEqual(expected)
  expect(effect.end).toBe(reference.end)
  await page.getByRole('slider', { name: 'Frame repetition' }).press('ArrowRight')
  await expect.poll(() => preview.evaluate((v: HTMLVideoElement) => v.duration), { timeout: 90_000 })
    .toBeCloseTo((2 * effect.end - count * 40_000) / 1e6, 4)
  expect((await trace.jsonValue()).slice(-3)).toEqual(['first.h264', 'last.h264', 'out.mp4'])
})

test('phone Section can seek the full original before verified frames release Download', async ({ page, browserName, baseURL }) => {
  test.skip(browserName !== 'chromium', 'Requires H.264 WebCodecs')
  const origin = new URL(baseURL!).origin
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  test.skip(!await page.evaluate(() => typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined'),
    'Requires WebCodecs')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // Hold just the final verified result so the early edit cannot race it.
  const gate = await page.evaluateHandle(() => {
    const state = { release: null as null | (() => void), loads: 0 }
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = new Proxy(send, {
      apply(send, worker, args) {
        if (args[0]?.file instanceof File && args[0]?.end) {
          state.loads++
          worker.addEventListener('message', (event: MessageEvent) => {
            if (!event.data?.timeline || state.release) return
            event.stopImmediatePropagation()
            state.release = () => worker.dispatchEvent(new MessageEvent('message', { data: event.data }))
          }, { capture: true })
        }
        return Reflect.apply(send, worker, args)
      },
    })
    return state
  })
  const { buffer } = await longClip()
  await page.locator('input[type=file]').first().setInputFiles({ name: 'early.mp4', mimeType: 'video/mp4', buffer })
  const section = page.getByRole('button', { name: 'Section', exact: true })
  await expect(section).toBeEnabled({ timeout: 15_000 })
  await section.click()
  const start = page.getByRole('spinbutton', { name: 'Section in' })
  const download = page.getByRole('button', { name: /Download MP4/ })
  await expect(download).toBeDisabled()
  await start.fill('400')
  const original = page.locator('[data-preview-pair]:not([aria-hidden]) video[aria-label="Original preview"]')
  await expect.poll(() => original.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(16, 2)
  await expect(download).toBeDisabled()
  await expect.poll(() => gate.evaluate(state => !!state.release), { timeout: 30_000 }).toBe(true)
  await gate.evaluate(state => state.release!())
  await expect(download).toBeEnabled({ timeout: 30_000 })
  await expect(start).toHaveValue('400')
  expect(await gate.evaluate(state => state.loads)).toBe(1)
})
