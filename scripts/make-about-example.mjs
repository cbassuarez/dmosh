// Real-footage example through the actual dmosh browser UI.
// DMOSH_EXAMPLE_CREDIT_JSON='{"title":"...","creator":"...","license":"..."}' \
// DMOSH_EXAMPLE_CHROMIUM=/path/to/chromium \
// node scripts/make-about-example.mjs <local-preview-url> <raw-source-path> [start-seconds]
// Optional DMOSH_EXAMPLE_OUTPUT_DIR overrides public/examples for private proof.
// Optional DMOSH_EXAMPLE_AMOUNT changes the real UI Amount (default 70).
// Existing assets are preserved; new files are copied only after validation.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFile, mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
assert(process.argv[2] && process.argv[3], 'Usage: make-about-example.mjs <local-preview-url> <raw-source-path> [start-seconds]')
const preview = new URL(process.argv[2])
assert(['127.0.0.1', 'localhost', '[::1]'].includes(preview.hostname), 'Use a local production preview.')
const rawSource = resolve(process.argv[3])
const startSeconds = Number(process.argv[4] ?? 0)
assert(Number.isFinite(startSeconds) && startSeconds >= 0, 'Start seconds must be nonnegative.')
const amountPercent = Number(process.env.DMOSH_EXAMPLE_AMOUNT ?? 70)
assert(Number.isInteger(amountPercent) && amountPercent >= 0 && amountPercent <= 100, 'Amount must be an integer from 0 to 100.')
assert(process.env.DMOSH_EXAMPLE_CREDIT_JSON, 'Supply confirmed source credit as DMOSH_EXAMPLE_CREDIT_JSON.')
const credit = JSON.parse(process.env.DMOSH_EXAMPLE_CREDIT_JSON)
for (const field of ['title', 'creator', 'license']) assert(typeof credit[field] === 'string' && credit[field].trim(), `Source credit needs ${field}.`)
const outputDir = resolve(process.env.DMOSH_EXAMPLE_OUTPUT_DIR || join(root, 'public/examples'))
const evidenceDir = await mkdtemp(join(tmpdir(), 'dmosh-flower-example-'))
const staged = join(evidenceDir, 'assets')
await mkdir(staged)
const file = name => join(staged, name)
const sourcePath = file('flower-source.mp4')
const resultPath = file('flower-result.mp4')
const comparisonPath = file('flower-comparison.mp4')
const durationSeconds = 2
const fps = 24
const sourceFrameCount = durationSeconds * fps
const holdsPerPFrame = 2 + Math.round((amountPercent / 100) * 3)
const expectedFrames = 1 + (sourceFrameCount - 1) * holdsPerPFrame
const timescale = 57600 // dmosh's mp4-muxer default, divisible by 24.

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  if (result.error) throw result.error
  assert.equal(result.status, 0, `${command} failed: ${result.stderr}`)
  return result.stdout.trim()
}
const probe = path => JSON.parse(run('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', path]))
const decodedPTS = path => JSON.parse(run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_frames', '-show_entries', 'frame=pts', '-of', 'json', path])).frames.map(frame => frame.pts)
const hash = async path => createHash('sha256').update(await readFile(path)).digest('hex')
const rawProbe = probe(rawSource)
const selectedColor = video => Object.fromEntries(['color_primaries', 'color_transfer', 'color_space', 'color_range'].map(key => [key, video[key] ?? 'unknown']))
const rawVideo = rawProbe.streams.find(stream => stream.codec_type === 'video')
let normalizedInput = rawSource
let hdrConversion = null
if (['arib-std-b67', 'smpte2084'].includes(rawVideo.color_transfer)) {
  normalizedInput = process.env.DMOSH_EXAMPLE_SDR_INPUT ? resolve(process.env.DMOSH_EXAMPLE_SDR_INPUT) : join(evidenceDir, 'apple-sdr.mp4')
  if (!process.env.DMOSH_EXAMPLE_SDR_INPUT) run('swift', ['-module-cache-path', join(evidenceDir, 'swift-cache'), join(root, 'scripts/normalize-example-hdr.swift'), rawSource, normalizedInput])
  const intermediateVideo = probe(normalizedInput).streams.find(stream => stream.codec_type === 'video')
  assert.deepEqual(selectedColor(intermediateVideo), { color_primaries: 'bt709', color_transfer: 'bt709', color_space: 'bt709', color_range: 'tv' }, 'Apple intermediate must be confirmed SDR BT.709.')
  hdrConversion = { method: 'Apple AVFoundation H.264 SDR export with explicit BT.709 composition', helper: 'scripts/normalize-example-hdr.swift', reusedApprovedIntermediate: !!process.env.DMOSH_EXAMPLE_SDR_INPUT, intermediateSHA256: await hash(normalizedInput), outputColor: selectedColor(intermediateVideo) }
}
assert(Number(rawProbe.format.duration) >= startSeconds + durationSeconds, 'Source does not contain the requested excerpt.')
const sourceArgs = [
  '-hide_banner', '-loglevel', 'error', '-y', '-ss', String(startSeconds), '-i', normalizedInput,
  '-map', '0:v:0', '-t', String(durationSeconds), '-vf', 'fps=24,scale=960:540:force_original_aspect_ratio=increase,crop=960:540,setsar=1,setpts=N/(24*TB)',
  '-frames:v', String(sourceFrameCount), '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '24', '-bf', '0', '-g', '48',
  '-pix_fmt', 'yuv420p', '-fps_mode', 'cfr', '-r', '24', '-video_track_timescale', String(timescale),
  '-threads', '1', '-map_metadata', '-1', '-movflags', '+faststart', sourcePath,
]
run('ffmpeg', sourceArgs)
console.log(`Normalized source staged in ${evidenceDir}; starting actual P-frame duplication render.`)

const browser = await chromium.launch({ headless: true, ...(process.env.DMOSH_EXAMPLE_CHROMIUM ? { executablePath: process.env.DMOSH_EXAMPLE_CHROMIUM } : {}) })
const browserVersion = browser.version()
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true })
const page = await context.newPage()
const pageErrors = []
const wasmCoreRequests = []
page.on('pageerror', error => pageErrors.push(error.message))
context.on('request', request => { if (/ffmpeg-core\.(?:js|wasm)/.test(request.url())) wasmCoreRequests.push(request.url()) })
let engineAssets
let onboardingDismissed = false
let support
try {
  await page.goto(preview.href, { waitUntil: 'domcontentloaded' })
  const effectButton = page.getByRole('button', { name: 'P-frame duplication', exact: true, includeHidden: true })
  await effectButton.waitFor({ state: 'visible' })
  const startButton = page.getByRole('dialog').getByRole('button', { name: 'Start', exact: true })
  if (await startButton.isVisible()) { await startButton.click(); onboardingDismissed = true }
  await effectButton.click()
  const amount = page.getByRole('slider', { name: 'Amount', exact: true })
  await amount.focus()
  await amount.press('Home')
  for (let i = 0; i < amountPercent; i += 1) await amount.press('ArrowRight')
  assert.equal(await amount.inputValue(), String(amountPercent / 100))
  assert.equal(await page.getByRole('slider', { name: 'Mosh start', exact: true }).inputValue(), '0')
  assert.equal(await page.getByRole('slider', { name: 'Mosh end', exact: true }).inputValue(), '100')
  assert.equal(await page.getByRole('button', { name: 'Keep audio', exact: true }).locator('span').count(), 1)
  const scriptURLs = await page.locator('script[src]').evaluateAll(scripts => scripts.map(script => script.src))
  engineAssets = scriptURLs.map(url => new URL(url).pathname)
  support = { codecEngine: 'ffmpeg.wasm' }
  await page.locator('input[type="file"]').first().setInputFiles(sourcePath)
  // Normal Source-tab selection cancels the debounced low-resolution preview.
  await page.getByRole('button', { name: 'source', exact: true }).click()
  await page.screenshot({ path: join(evidenceDir, 'settings.png') })
  await page.getByRole('button', { name: 'Mosh', exact: true }).click()
  const downloadLink = page.locator('a[download]')
  await downloadLink.waitFor({ state: 'visible', timeout: 180_000 })
  const downloadEvent = page.waitForEvent('download')
  await downloadLink.click()
  await (await downloadEvent).saveAs(resultPath)
  console.log(`Actual codec UI download saved: ${resultPath}`)
  await page.screenshot({ path: join(evidenceDir, 'result.png') })
  assert.deepEqual(pageErrors, [], 'Browser page error.')
  assert(wasmCoreRequests.length > 0, 'Expected the actual ffmpeg.wasm codec path.')
} finally { await browser.close() }
await writeFile(join(evidenceDir, 'render-proof.json'), `${JSON.stringify({ browserVersion, engineAssets, onboardingDismissed, support, wasmCoreRequests }, null, 2)}\n`)
if (process.env.DMOSH_EXAMPLE_RENDER_ONLY === '1') { console.log(JSON.stringify({ evidenceDir, sourcePath, resultPath, expectedFrames, sourceFrameCount, holdsPerPFrame })); process.exit(0) }

const sourceProbe = probe(sourcePath)
const resultProbe = probe(resultPath)
const sourceVideo = sourceProbe.streams.find(stream => stream.codec_type === 'video')
const resultVideo = resultProbe.streams.find(stream => stream.codec_type === 'video')
const sourcePTS = decodedPTS(sourcePath)
const resultPTS = decodedPTS(resultPath)
assert.equal(sourcePTS.length, sourceFrameCount, 'Source frame count differs from the normalized excerpt.')
assert.equal(resultPTS.length, expectedFrames, 'Actual codec output did not produce the expected I/P-frame repeat count.')
const physicalPTSMatch = (pts, timeBase, frameIndex) => {
  const [num, den] = timeBase.split('/').map(BigInt)
  return BigInt(pts) * num * BigInt(fps) === BigInt(frameIndex) * den
}
assert(resultPTS.every((pts, index) => physicalPTSMatch(pts, resultVideo.time_base, index)), 'Result physical timestamps are not exact CFR24.')
assert(sourcePTS.every((pts, index) => pts === index * (timescale / fps)), 'Source is not exact CFR24 from zero.')
assert.equal(resultVideo.width, 960)
assert.equal(resultVideo.height, 540)
const sourceColor = selectedColor(sourceVideo)
const resultColor = selectedColor(resultVideo)
const bt709 = { color_primaries: 'bt709', color_transfer: 'bt709', color_space: 'bt709', color_range: 'tv' }
const smpte170m = { color_primaries: 'smpte170m', color_transfer: 'smpte170m', color_space: 'smpte170m', color_range: 'tv' }
assert.deepEqual(sourceColor, bt709, 'The normalized source must have a known BT.709 representation.')
let resultPairFilter = 'null'
if (JSON.stringify(resultColor) === JSON.stringify(smpte170m)) resultPairFilter = 'colorspace=all=bt709:iall=smpte170m:irange=tv:range=tv'
else if (Object.values(resultColor).every(value => value === 'unknown')) {
  // The actual codec path keeps the normalized BT.709 YUV planes through
  // MPEG-4 AVI and H.264, whose container omits color tags. The seed-frame
  // measurement below checks that explicit interpretation before pairing.
  resultPairFilter = 'setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709'
} else assert.deepEqual(resultColor, bt709, 'Unknown result color representation; inspect before pairing.')
const firstRGB = (path, filter = 'null') => {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', path, '-map', '0:v:0', '-frames:v', '1', '-vf', filter, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 8 * 1024 * 1024 })
  assert.equal(result.status, 0, String(result.stderr))
  return result.stdout
}
const sourceRGB = firstRGB(sourcePath)
const resultRGB = firstRGB(resultPath, resultPairFilter)
assert.equal(sourceRGB.length, resultRGB.length)
let sumError = 0
const channelError = [0, 0, 0]
for (let i = 0; i < sourceRGB.length; i += 1) { const error = Math.abs(sourceRGB[i] - resultRGB[i]); sumError += error; channelError[i % 3] += error }
const colorRoundtrip = { source: sourceColor, result: resultColor, pairingRepresentation: bt709, resultPairingConversion: resultPairFilter, orientationCorrection: 'none', firstFrameRGBMeanAbsoluteError: sumError / sourceRGB.length, channelMeanAbsoluteError: channelError.map(error => error / (sourceRGB.length / 3)) }
await writeFile(join(evidenceDir, 'color-roundtrip.json'), `${JSON.stringify(colorRoundtrip, null, 2)}\n`)
for (const [path, label, filter] of [[sourcePath, 'source', 'null'], [resultPath, 'result', resultPairFilter]]) run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', path, '-vf', filter, '-frames:v', '1', '-q:v', '2', join(evidenceDir, `first-${label}.jpg`)])
console.log(JSON.stringify({ actualRender: resultPath, colorRoundtrip }))
assert(colorRoundtrip.firstFrameRGBMeanAbsoluteError < 6, 'First-frame color roundtrip needs review before pairing.')
const baselinePath = file('flower-baseline-lossless.mp4')
const frameMap = [0]
for (let frame = 1; frame < sourceFrameCount; frame += 1) for (let hold = 0; hold < holdsPerPFrame; hold += 1) frameMap.push(frame)
assert.equal(frameMap.length, expectedFrames)
const decodedSource = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', sourcePath, '-map', '0:v:0', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 128 * 1024 * 1024 })
assert.equal(decodedSource.status, 0, String(decodedSource.stderr))
const allSourceRGB = decodedSource.stdout
const frameBytes = 960 * 540 * 3
assert.equal(allSourceRGB.length, sourceFrameCount * frameBytes)
const baselineEncoder = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', '960x540', '-framerate', '24', '-i', 'pipe:0', '-an', '-c:v', 'libx264rgb', '-crf', '0', '-preset', 'fast', '-bf', '0', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'rgb', '-color_range', 'pc', '-video_track_timescale', String(timescale), '-threads', '1', '-map_metadata', '-1', '-movflags', '+faststart', baselinePath], { stdio: ['pipe', 'ignore', 'pipe'] })
let baselineError = ''
baselineEncoder.stderr.on('data', chunk => { baselineError += chunk })
const baselineExit = new Promise((resolveExit, reject) => { baselineEncoder.once('error', reject); baselineEncoder.once('close', code => code === 0 ? resolveExit() : reject(new Error(baselineError))) })
for (const frame of frameMap) if (!baselineEncoder.stdin.write(allSourceRGB.subarray(frame * frameBytes, (frame + 1) * frameBytes))) await once(baselineEncoder.stdin, 'drain')
baselineEncoder.stdin.end()
await baselineExit
const baselineDecoder = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', baselinePath, '-map', '0:v:0', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] })
let decodeError = ''
baselineDecoder.stderr.on('data', chunk => { decodeError += chunk })
const decodeExit = new Promise((resolveExit, reject) => { baselineDecoder.once('error', reject); baselineDecoder.once('close', code => code === 0 ? resolveExit() : reject(new Error(decodeError))) })
let verifiedBytes = 0
const baselineRGBHash = createHash('sha256')
for await (const chunk of baselineDecoder.stdout) {
  baselineRGBHash.update(chunk)
  let offset = 0
  while (offset < chunk.length) {
    const frameIndex = Math.floor(verifiedBytes / frameBytes)
    const withinFrame = verifiedBytes % frameBytes
    const length = Math.min(chunk.length - offset, frameBytes - withinFrame)
    assert(frameIndex < frameMap.length)
    const sourceOffset = frameMap[frameIndex] * frameBytes + withinFrame
    assert(chunk.subarray(offset, offset + length).equals(allSourceRGB.subarray(sourceOffset, sourceOffset + length)), `Clean baseline changed source pixels at output frame ${frameIndex}.`)
    verifiedBytes += length
    offset += length
  }
}
await decodeExit
assert.equal(verifiedBytes, expectedFrames * frameBytes)
const baselineProbe = probe(baselinePath)
const baselinePTS = decodedPTS(baselinePath)
assert.equal(baselinePTS.length, expectedFrames)
assert(baselinePTS.every((pts, index) => physicalPTSMatch(pts, baselineProbe.streams[0].time_base, index)))
console.log(`Verified ${expectedFrames} clean held frames byte-for-byte against source RGB.`)
run('ffmpeg', [
  '-hide_banner', '-loglevel', 'error', '-y', '-i', baselinePath, '-i', resultPath,
  '-filter_complex', `[0:v]scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p,setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709,setpts=PTS-STARTPTS[left];[1:v]${resultPairFilter},setpts=PTS-STARTPTS[right];[left][right]hstack=inputs=2:shortest=1,setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709[pair]`,
  '-map', '[pair]', '-frames:v', String(expectedFrames), '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '25', '-bf', '0',
  '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv', '-r', '24', '-fps_mode', 'cfr', '-video_track_timescale', String(timescale),
  '-threads', '1', '-map_metadata', '-1', '-movflags', '+faststart', comparisonPath,
])
const comparisonProbe = probe(comparisonPath)
assert.equal(comparisonProbe.streams[0].width, 1920)
assert.equal(comparisonProbe.streams[0].height, 540)
assert.deepEqual(selectedColor(comparisonProbe.streams[0]), bt709, 'Paired stream is not shared BT.709.')
assert.deepEqual(decodedPTS(comparisonPath), baselinePTS, 'Paired stream changed the exact held-frame timing.')
for (const path of [sourcePath, resultPath, baselinePath, comparisonPath]) run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-xerror', '-i', path, '-f', 'null', '-'])
const posterTime = Number((expectedFrames / fps / 2).toFixed(6))
for (const [path, name, filter] of [[baselinePath, 'flower-source.jpg', 'null'], [resultPath, 'flower-result.jpg', resultPairFilter]]) run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(posterTime), '-i', path, '-vf', filter, '-frames:v', '1', '-q:v', '3', file(name)])
// Same image coordinates: source-left half plus result-right half. This is
// not a scaled-down side-by-side frame, and contains no labels or HUD.
run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(posterTime), '-i', comparisonPath,
  '-filter_complex', '[0:v]split=2[a][b];[a]crop=480:540:0:0[left];[b]crop=480:540:1440:0[right];[left][right]hstack=inputs=2[poster]',
  '-map', '[poster]', '-frames:v', '1', '-q:v', '3', file('flower-comparison.jpg')])

async function describe(path, data) {
  const video = data.streams.find(stream => stream.codec_type === 'video')
  return { file: `/examples/${basename(path)}`, bytes: (await stat(path)).size, sha256: await hash(path), duration: Number(data.format.duration), codec: video.codec_name, width: video.width, height: video.height, frameRate: video.r_frame_rate, timeBase: video.time_base, decodedFrames: decodedPTS(path).length, color: selectedColor(video), audioStreams: data.streams.filter(stream => stream.codec_type === 'audio').length }
}
const manifest = {
  credit,
  originalInput: { fileName: basename(rawSource), bytes: (await stat(rawSource)).size, sha256: await hash(rawSource), duration: Number(rawProbe.format.duration), codec: rawVideo.codec_name, color: selectedColor(rawVideo) },
  hdrConversion,
  generator: 'scripts/make-about-example.mjs',
  transformations: {
    source: `Excerpt ${startSeconds}–${startSeconds + durationSeconds}s; centered crop/resize to 960×540; CFR24; H.264 without B-frames; silent; metadata removed. Original input unchanged.`,
    result: 'Actual full Mosh download from dmosh P-frame duplication, copied without re-encoding.',
    comparison: `One H.264 stream, original LEFT/result RIGHT, 1920×540; result color conversion before pairing: ${resultPairFilter}; shared BT.709/tv; no labels/HUD/text; recompressed at CRF25. No orientation correction.`,
    posters: `Frame at ${posterTime}s of the paired timeline; source poster uses the corresponding clean held frame. Comparison poster is clean-left/result-right at matching image coordinates, 960×540.`,
  },
  recipe: { effect: 'P-frame duplication', amount: `${amountPercent} smear`, range: 'whole clip', keepAudio: false, startSeconds, durationSeconds },
  engineOptions: { effect: 'bloom', intensity: amountPercent / 100, range: { start: 0, end: 1 }, keepAudio: false, maxDimension: 960 },
  browserVersion, engineAssets, onboardingDismissed, support, wasmCoreRequests: wasmCoreRequests.map(url => new URL(url).pathname),
  checkoutCommit: run('git', ['rev-parse', 'HEAD']), ffmpegVersion: run('ffmpeg', ['-version']).split('\n')[0],
  timing: { sourceFrameCount, resultFrameCount: expectedFrames, baselineFrameCount: expectedFrames, exactPhysicalPTSMatch: true, baselineTimeBase: baselineProbe.streams[0].time_base, resultTimeBase: resultVideo.time_base, holdsPerPFrame, frameMap, baselineDecodedRGBMatchesSourceExactly: true, baselineDecodedRGBSHA256: baselineRGBHash.digest('hex') },
  beforeDisclosure: `The clean before holds source frame 0 once and every later frame ${holdsPerPFrame} times to match the codec's repeated-frame timeline. The source download remains the original normalized ${durationSeconds}-second excerpt.`,
  colorRoundtrip,
  fullDecodeChecks: ['source', 'downloaded result', 'lossless clean baseline', 'paired stream'],
  source: await describe(sourcePath, sourceProbe), result: await describe(resultPath, resultProbe), comparison: await describe(comparisonPath, comparisonProbe), posterTime,
}
const names = ['flower-source.mp4', 'flower-result.mp4', 'flower-comparison.mp4', 'flower-source.jpg', 'flower-result.jpg', 'flower-comparison.jpg']
manifest.posters = await Promise.all(names.filter(name => name.endsWith('.jpg')).map(async name => ({ file: `/examples/${name}`, bytes: (await stat(file(name))).size, sha256: await hash(file(name)) })))
manifest.totalAssetBytes = (await Promise.all(names.map(async name => (await stat(file(name))).size))).reduce((sum, bytes) => sum + bytes, 0)
if (manifest.totalAssetBytes >= 5 * 1024 * 1024) console.log(`Asset pack exceeds preferred 5 MiB: ${manifest.totalAssetBytes} bytes.`)
await writeFile(file('flower-example.json'), `${JSON.stringify(manifest, null, 2)}\n`)
await writeFile(join(evidenceDir, 'source-probe.json'), `${JSON.stringify(sourceProbe, null, 2)}\n`)
await writeFile(join(evidenceDir, 'result-probe.json'), `${JSON.stringify(resultProbe, null, 2)}\n`)
await writeFile(join(evidenceDir, 'decoded-pts.json'), `${JSON.stringify({ source: sourcePTS, baseline: baselinePTS, result: resultPTS, frameMap }, null, 2)}\n`)
await mkdir(outputDir, { recursive: true })
for (const name of [...names, 'flower-example.json']) await copyFile(file(name), join(outputDir, name))
console.log(JSON.stringify({ evidenceDir, outputDir, manifest }, null, 2))
