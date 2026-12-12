// Reproduce the eight real-engine flower examples without uploading footage.
// node scripts/make-effect-gallery.mjs /absolute/path/IMG_0456.MOV
// Append --detents to render only the editor's labeled hover previews.
// Append --compression to render the codec compression hover previews.
// Append --motion-black to render the black-background Motion lens previews.
// Optional DMOSH_GALLERY_SDR, DMOSH_GALLERY_WORK, DMOSH_GALLERY_CHROMIUM,
// DMOSH_GALLERY_OUTPUT, DMOSH_GALLERY_PORT. Uses installed Vite/Playwright/ffmpeg.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile, copyFile, rename, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve, join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { chromium } from '@playwright/test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
assert(process.argv[2], 'Usage: make-effect-gallery.mjs <authorized original IMG_0456.MOV> [--detents | --compression | --motion-black]')
const raw = resolve(process.argv[2])
const modes = process.argv.slice(3).filter(arg => ['--detents', '--compression', '--motion-black'].includes(arg))
assert(modes.length <= 1, 'Choose one set of hover previews to render.')
const blackMotionOnly = modes[0] === '--motion-black'
const detentsOnly = modes[0] === '--detents' || blackMotionOnly
const compressionOnly = modes[0] === '--compression'
const needsTransitionClips = !compressionOnly && !blackMotionOnly
const detentEffects = ['flow', 'transition', 'bloomBurst', 'bloom', 'stutter', 'shuffle', 'motionExtraction']
const work = process.env.DMOSH_GALLERY_WORK ? resolve(process.env.DMOSH_GALLERY_WORK) : await mkdtemp(join(tmpdir(), 'dmosh-effect-gallery-'))
const publicPath = '/examples/effects'
const outputGroup = compressionOnly ? 'compression' : detentsOnly ? 'detents' : ''
const out = resolve(process.env.DMOSH_GALLERY_OUTPUT || join(root, 'public', publicPath, outputGroup))
await mkdir(work, { recursive: true }); await mkdir(out, { recursive: true })
const fps = 24, seed = 0x6d6f7368
const source = join(work, 'source.mp4'), clipA = join(work, 'transition-a.mp4'), clipB = join(work, 'transition-b.mp4')
const credit = JSON.parse(await readFile(join(root, 'public/examples/flower-example.json'), 'utf8')).credit
const recipes = [
  { id: 'flow', name: 'Optical-flow warp', unit: '1.3% warp limit, selected source frames [96,124)', intensity: 0.1, previewStart: 3.75, posterTime: 4.8 },
  { id: 'bloom', name: 'P-frame duplication', unit: '2× frame repetition', intensity: 0, previewStart: 4 },
  { id: 'bloomBurst', name: 'Peak-frame repeat', unit: '50 extra frames', intensity: 1, previewStart: null },
  { id: 'stutter', name: 'Interval repeat', unit: 'Every 6 motion frames, 2 extra copies', intensity: 0.625, repeat: 2, previewStart: 3.5 },
  { id: 'shuffle', name: 'P-frame shuffle', unit: '6-frame groups', intensity: 2 / 7, previewStart: 2 },
  { id: 'sort', name: 'Residual sort', unit: 'Descending residual size', previewStart: 2 },
  { id: 'reverse', name: 'P-frame reversal', unit: 'Reverse predicted-frame order', previewStart: 3 },
  { id: 'transition', name: 'I-frame removal', unit: '70% removal window in clip B, I-frames only', intensity: 0.7, previewStart: 4.5 },
].map(recipe => ({ ...recipe, options: { effect: recipe.id, ...(recipe.intensity === undefined ? {} : { intensity: recipe.intensity }), compression: 6, maxDimension: 640, keepAudio: false, seed, range: { start: 0, end: 1 }, dropI: true, dropP: false, ...(recipe.repeat ? { repeat: recipe.repeat } : {}), ...(recipe.id === 'flow' ? { frameRange: { in: 96, out: 124 } } : {}), ...(recipe.id === 'transition' ? { comparison: true } : {}) } }))
function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  if (result.error) throw result.error
  assert.equal(result.status, 0, `${command}: ${result.stderr}`)
  return result.stdout.trim()
}
const hash = async path => createHash('sha256').update(await readFile(path)).digest('hex')
const probe = path => JSON.parse(run('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', path]))
const video = info => info.streams.find(stream => stream.codec_type === 'video')
const color = stream => Object.fromEntries(['color_primaries', 'color_transfer', 'color_space', 'color_range'].map(key => [key, stream[key] ?? 'unknown']))
const bt709 = { color_primaries: 'bt709', color_transfer: 'bt709', color_space: 'bt709', color_range: 'tv' }
const tags = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv']
const ff = args => run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args.slice(0, -1), '-threads', '1', args.at(-1)])
const original = probe(raw)
assert.equal(Number(video(original).nb_read_frames), 250, 'Expected all 250 original frames.')
assert.equal(await hash(raw), 'a24c7a451e03ea18c2f6ed6bed5eb93df2164db47599d4eedeab753ba4b4d4a0', 'Credit/recipe belongs to the approved original flower clip.')
const sdr = process.env.DMOSH_GALLERY_SDR ? resolve(process.env.DMOSH_GALLERY_SDR) : join(work, 'apple-sdr.mp4')
try { await stat(sdr) } catch {
  run('swift', ['-module-cache-path', join(work, 'swift-cache'), join(root, 'scripts/normalize-example-hdr.swift'), raw, sdr])
}
const sdrInfo = probe(sdr)
assert.deepEqual(color(video(sdrInfo)), bt709)
assert.equal(Number(video(sdrInfo).nb_read_frames), 250)
// Keep every frame in order; assign the original's nominal 24-fps frame clock.
ff(['-i', sdr, '-map', '0:v:0', '-vf', 'scale=640:360,setsar=1,setpts=N/(24*TB)', '-frames:v', '250', '-r', '24', '-an', '-c:v', 'libx264', '-profile:v', 'baseline', '-preset', 'medium', '-crf', '18', '-bf', '0', '-g', '48', '-pix_fmt', 'yuv420p', ...tags, '-video_track_timescale', '57600', '-map_metadata', '-1', '-movflags', '+faststart', source])
// The later half first creates a visible editorial cut. Every original frame is
// used exactly once across A+B. Engine-generated reference follows retained frames.
if (needsTransitionClips) {
  for (const [path, start, end] of [[clipA, 125, 250], [clipB, 0, 125]]) ff(['-i', source, '-vf', `trim=start_frame=${start}:end_frame=${end},setpts=N/(24*TB)`, '-frames:v', '125', '-r', '24', '-an', '-c:v', 'libx264', '-profile:v', 'baseline', '-preset', 'medium', '-crf', '18', '-bf', '0', '-g', '48', '-pix_fmt', 'yuv420p', ...tags, '-map_metadata', '-1', '-movflags', '+faststart', path])
}
const selectedIDs = blackMotionOnly ? ['motionExtraction']
  : compressionOnly ? undefined : process.env.DMOSH_GALLERY_EFFECTS?.split(',').filter(Boolean)
const availableEffects = detentsOnly ? detentEffects : recipes.map(recipe => recipe.id)
assert(!selectedIDs || selectedIDs.every(id => availableEffects.includes(id)), 'Unknown effect filter.')
const sourceSHA256 = await hash(source)
const engineFiles = ['datamosh.ts', 'ops.ts', 'avi.ts', 'webcodecs.ts', 'mediaPreparation.ts', 'ffmpeg.ts', 'processQueue.ts', 'backend.ts', 'codecCompression.ts', 'selectionComposite.ts', 'selection.ts', 'renderArtifacts.ts', 'frameTimeline.ts', 'sectionTiming.ts']
if (detentsOnly || compressionOnly) engineFiles.push('motionExtraction.ts')
const engineSourceSHA256 = Object.fromEntries(await Promise.all(engineFiles.map(async name => [name, await hash(join(root, 'src/mosh', name))])))
if (blackMotionOnly) engineSourceSHA256['motion_black.ffgraph'] = await hash(join(root, 'crates/dmosh-core/src/mosh/motion_black.ffgraph'))
const fingerprint = options => createHash('sha256').update(JSON.stringify({ options, sourceSHA256, engineSourceSHA256 })).digest('hex')
let previousEffects = []
if (selectedIDs && !detentsOnly) { try { previousEffects = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8')).effects.filter(effect => !selectedIDs.includes(effect.id)) } catch { /* A first partial run has no previous gallery. */ } }
const fsURL = path => `/@fs/${path}`
await writeFile(join(work, 'index.html'), '<!doctype html><html><body><p>Local effect gallery renderer</p><script type="module" src="./engine.ts"></script></body></html>')
await writeFile(join(work, 'engine.ts'), `
import {processMoshQueued,queueMediaTask} from '/src/mosh/processQueue.ts';
import {withFfmpegJob,getFFmpeg} from '/src/mosh/ffmpeg.ts';
import {getEffectControl,toIntensity} from '/src/app/effectControls.ts';
${compressionOnly ? "import {CODEC_COMPRESSION} from '/src/mosh/codecCompression.ts';\nimport {bloom} from '/src/mosh/ops.ts';" : ''}
import {datamosh} from '/src/mosh/datamosh.ts';
import {gpuDatamosh,isGpuMoshSupported} from '/src/mosh/webcodecs.ts';
import {getRenderReference} from '/src/mosh/renderArtifacts.ts';
import {parseAvi,frameType} from '/src/mosh/avi.ts';
const paths=${JSON.stringify({ source: fsURL(source), ...(needsTransitionClips ? { a: fsURL(clipA), b: fsURL(clipB) } : {}) })};
const files={};for(const [name,path] of Object.entries(paths))files[name]=new File([await(await fetch(path)).blob()],name+'.mp4',{type:'video/mp4'});
function peakMotionFrame(bytes) {
  const { chunks } = parseAvi(bytes);
  let inputFrame = -1, size = -1;
  chunks.forEach((chunk, index) => {
    if (frameType(chunk.data) === 'P' && chunk.data.length > size) {
      inputFrame = index;
      size = chunk.data.length;
    }
  });
  return { inputFrame, bytes: size };
}
const ff=await getFFmpeg();const read=ff.readFile.bind(ff);let current,peak;
ff.readFile=async(...args)=>{const bytes=await read(...args);if(current==='bloomBurst'&&args[0]==='work.avi')peak=peakMotionFrame(bytes);return bytes;};
async function base64(blob){const bytes=new Uint8Array(await blob.arrayBuffer());let text='';for(let n=0;n<bytes.length;n+=8192)text+=String.fromCharCode(...bytes.subarray(n,n+8192));return btoa(text)}
window.renderGalleryEffect=async(recipe)=>{current=recipe.id;peak=null;const phases=[];const start=performance.now();const progress=(ratio,phase)=>{if(phases.at(-1)?.phase!==phase){phases.push({phase,ratio,ms:performance.now()-start});console.log(recipe.id,phase)}};const inputs=recipe.id==='transition'?[files.a,files.b]:[files.source];
const result=recipe.id==='flow'?await queueMediaTask(()=>withFfmpegJob({},()=>gpuDatamosh(inputs[0],recipe.options,progress))):await processMoshQueued(inputs,recipe.options,progress);
const reference=getRenderReference(result);return {base64:await base64(result),reference:reference?await base64(reference):null,phases,peak,elapsedMs:performance.now()-start,gpuSupported:isGpuMoshSupported()};};window.ready=true;
window.detentRecipes = ids => ids.flatMap(effect => (getEffectControl(effect)?.ticks ?? [])
  .filter(tick => tick.label !== undefined)
  .map(({ value, label }) => ({ effect, value, label, intensity: toIntensity(effect, value) })));
${compressionOnly ? "window.compressionSettings = repetitions => ({ ...CODEC_COMPRESSION, intensity: toIntensity('bloom', repetitions) });" : ''}
window.renderDetent = options => queueMediaTask(() => withFfmpegJob({}, async () => {
  const inputs = options.effect === 'transition' ? [files.a, files.b] : [files.source];
  const ff = await getFFmpeg();
  const originalRead = ff.readFile;
  const originalExec = ff.exec;
  let peakFrame, qscale, frameMap;
  if (${compressionOnly}) ff.exec = (args, ...rest) => {
    const codec = args.indexOf('-c:v');
    const scale = args.indexOf('-qscale:v');
    if (args[codec + 1] === 'mpeg4' && scale !== -1) qscale = Number(args[scale + 1]);
    return originalExec.call(ff, args, ...rest);
  };
  if (options.effect === 'bloomBurst' || ${compressionOnly}) ff.readFile = async (...args) => {
    const bytes = await originalRead.apply(ff, args);
    if (args[0] === 'work.avi') {
      if (${compressionOnly}) {
        const { chunks } = parseAvi(bytes);
        const sourceIndices = new Map(chunks.map((chunk, index) => [chunk, index]));
        frameMap = bloom(chunks, options.intensity).map(chunk => sourceIndices.get(chunk));
      } else peakFrame = peakMotionFrame(bytes).inputFrame;
    }
    return bytes;
  };
  try {
    const blob = options.effect === 'flow'
      ? await gpuDatamosh(inputs[0], options)
      : await datamosh(inputs, options);
    return { body: await base64(blob), peakFrame, qscale, frameMap };
  } finally {
    ff.readFile = originalRead;
    ff.exec = originalExec;
  }
}));
`)
const server = await createServer({ root, configFile: false, cacheDir: join(work, 'vite-cache'), optimizeDeps: { exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'] }, server: { host: '127.0.0.1', port: Number(process.env.DMOSH_GALLERY_PORT || 5194), strictPort: true, hmr: false, fs: { allow: [root, work] } } })
await server.listen()
const browser = await chromium.launch({ headless: true, ...(process.env.DMOSH_GALLERY_CHROMIUM ? { executablePath: process.env.DMOSH_GALLERY_CHROMIUM } : {}), args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-angle=metal'] })
const context = await browser.newContext()
await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort())
const page = await context.newPage()
const errors = [], requests = []
page.on('pageerror', error => errors.push(error.message))
page.on('console', message => { if (message.type() === 'log') console.log(message.text()) })
context.on('request', request => requests.push({ method: request.method(), origin: new URL(request.url()).origin }))
const manifest = { version: 1, generatedAt: new Date().toISOString(), credit, generator: 'scripts/make-effect-gallery.mjs', sourceCommit: run('git', ['rev-parse', 'HEAD']), original: { fileName: basename(raw), bytes: (await stat(raw)).size, sha256: await hash(raw), frames: 250, nominalFrameRate: 24, probe: { duration: Number(original.format.duration), color: color(video(original)) } }, normalization: { method: 'Apple AVFoundation explicit BT.709 SDR composition, then 640×360 H.264; no frame omitted; nominal24fps timestamps assigned in order; silent, metadata removed, no orientation change', helper: 'scripts/normalize-example-hdr.swift', intermediateSHA256: await hash(sdr), intermediateFrames: 250, intermediateFrameRate: video(sdrInfo).avg_frame_rate, sourceSHA256: await hash(source) }, browser: browser.version(), engineSourceSHA256, comparison: { width: 1280, height: 360, perView: [640, 360], originalLeft: true, sourcePlayback: 'Original source plays chronologically at normal24fps; its final frame holds for longer results. It is never slowed to match an effect.', transitionException: 'A=originalframes125–249; B=0–124. Before is the engine-generated clean reference following the exact retained transition frames on the output clock.', audioStreams: 0 }, effects: previousEffects }
async function describe(path, url) {
  const info = probe(path), v = video(info)
  ff(['-i', path, '-map', '0:v:0', '-f', 'null', '-'])
  assert.equal(info.streams.filter(s => s.codec_type === 'audio').length, 0)
  assert.equal(v.codec_name, 'h264')
  assert.deepEqual(color(v), bt709)
  return { file: url, bytes: (await stat(path)).size, sha256: await hash(path), width: v.width, height: v.height, frameRate: v.avg_frame_rate, frames: Number(v.nb_read_frames), duration: Number(v.duration ?? info.format.duration), color: color(v), fullDecode: true }
}

async function encodeHover(renderPath, name, start, duration, crf) {
  const temp = join(work, name)
  ff(['-ss', String(start), '-i', renderPath, '-t', String(duration), '-vf',
    'scale=320:180,setsar=1,setpts=N/(24*TB),setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
    '-r', '24', '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf), '-bf', '0', '-g', '24', '-pix_fmt', 'yuv420p', ...tags,
    '-map_metadata', '-1', '-movflags', '+faststart', temp])
  const asset = await describe(temp, `${publicPath}/${outputGroup}/${name}`)
  assert.equal(asset.width, 320)
  assert.equal(asset.height, 180)
  assert.equal(asset.frameRate, '24/1')
  assert(asset.duration > 1)
  const decodedSignature = run('ffmpeg', ['-v', 'error', '-i', temp, '-map', '0:v:0', '-f', 'hash', '-hash', 'sha256', '-'])
  return { temp, asset: { ...asset, decodedSignature } }
}

function adjacentSimilarity(previous, current) {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'info', '-i', previous, '-i', current, '-lavfi', '[0:v][1:v]ssim=shortest=1', '-f', 'null', '-'], { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const similarity = Number(result.stderr.match(/All:([0-9.]+)/)?.[1])
  assert(similarity < 1, `${basename(current)}: no adjacent preview difference`)
  return similarity
}

async function publishHover(temp, name) {
  await copyFile(temp, join(out, `${name}.tmp`))
  await rename(join(out, `${name}.tmp`), join(out, name))
  await rm(temp)
}

async function renderCompression() {
  const repetitions = 3
  const { min, max, intensity } = await page.evaluate(value => window.compressionSettings(value), repetitions)
  const previewStartFrame = 1 + 39 * repetitions
  const previewFrames = 3 * fps
  const crf = 23
  const options = { effect: 'bloom', intensity, seed, maxDimension: 480, keepAudio: false }
  const renderPath = join(work, 'compression-render.mp4')
  const variants = []
  let sourceFrames
  try {
    for (let value = min; value <= max; value++) {
      const name = `${value}.mp4`
      const { body, qscale, frameMap } = await page.evaluate(options => window.renderDetent(options), { ...options, compression: value })
      assert.equal(qscale, value, 'Expected the configured qscale in the MPEG-4 encode.')
      const excerpt = frameMap.slice(previewStartFrame, previewStartFrame + previewFrames)
      assert.equal(excerpt.length, previewFrames)
      sourceFrames ??= excerpt
      assert.deepEqual(excerpt, sourceFrames, 'Compression previews have to show the same source pictures.')
      await writeFile(renderPath, Buffer.from(body, 'base64'))
      const { temp, asset } = await encodeHover(renderPath, name, previewStartFrame / fps, previewFrames / fps, crf)
      assert.equal(asset.frames, previewFrames)
      assert(!variants.some(variant => variant.decodedSignature === asset.decodedSignature), `${name}: decoded frames match another compression setting`)
      const adjacentSsim = variants.length ? adjacentSimilarity(join(out, `${value - 1}.mp4`), temp) : undefined
      await publishHover(temp, name)
      variants.push({ value, qscale, ...asset, ...(adjacentSsim !== undefined ? { adjacentSsim } : {}) })
      console.log(`Compression ${value}: MPEG-4 qscale ${qscale}, ${asset.frames} frames, ${asset.bytes} bytes${adjacentSsim === undefined ? '' : `, adjacent SSIM ${adjacentSsim}`}`)
    }
    assert.deepEqual(errors, [])
    assert(requests.every(request => request.method === 'GET'))
    await writeFile(join(out, 'manifest.json'), JSON.stringify({
      source: manifest.original,
      sdrSHA256: manifest.normalization.intermediateSHA256,
      sourceSHA256, engineSourceSHA256, browser: manifest.browser,
      recipe: { ...options, repetitions },
      excerpt: { outputStartFrame: previewStartFrame, frames: previewFrames, sourceStartFrame: sourceFrames[0], sourceEndFrame: sourceFrames.at(-1) + 1, playbackCrf: crf },
      variants,
    }, null, 2) + '\n')
    console.log(`Rendered ${variants.length} compression previews, ${variants.reduce((sum, asset) => sum + asset.bytes, 0)} bytes`)
  } finally { await rm(renderPath, { force: true }) }
}

async function renderDetents() {
  const settings = await page.evaluate(ids => window.detentRecipes(ids), selectedIDs ?? detentEffects)
  assert(settings.length, 'Choose at least one effect with a labeled detent.')
  const manifestPath = join(out, blackMotionOnly ? 'motionExtraction-black-manifest.json' : 'manifest.json')
  const previousManifest = selectedIDs && !blackMotionOnly
    ? await readFile(manifestPath, 'utf8').then(JSON.parse, error => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    : null
  const sdrSHA256 = manifest.normalization.intermediateSHA256
  if (previousManifest) {
    assert.equal(previousManifest.source.sha256, manifest.original.sha256, 'Existing detents use different source footage.')
    assert.equal(previousManifest.sdrSHA256, sdrSHA256, 'Existing detents use a different SDR source.')
  }
  const variants = []
  let previous
  const blackPlaybackCrf = 28
  const renderPath = join(work, 'detent-render.mp4')
  try {
    for (const setting of settings) {
      const { effect, value, intensity } = setting
      const name = `${effect}${blackMotionOnly ? '-black' : ''}-${value}.mp4`
      const options = { effect, intensity, seed, maxDimension: 480, compression: 8, keepAudio: false, dropI: true, dropP: false }
      if (effect === 'stutter') options.repeat = 4
      if (effect === 'motionExtraction') options.motionBlackBackground = blackMotionOnly
      // Brief feedback over clean lead-in and recovery keeps the flower visible.
      if (effect === 'flow') options.frameRange = { in: 96, out: 120 }
      const { body, peakFrame } = await page.evaluate(options => window.renderDetent(options), options)
      if (effect === 'bloomBurst') assert(peakFrame >= 0, 'Could not identify the peak motion frame for the loop.')
      await writeFile(renderPath, Buffer.from(body, 'base64'))
      const start = effect === 'bloomBurst' ? Math.max(0, (peakFrame - 8) / fps)
        : effect === 'transition' ? (125 - 9) / fps
        : effect === 'flow' ? (options.frameRange.in - 12) / fps
        : effect === 'bloom' ? (1 + 39 * value) / fps
        : effect === 'motionExtraction' ? 6.25
        : effect === 'stutter' ? 2 : 2.5
      // Show the full B segment so long removal windows expose later keyframe resets.
      const duration = effect === 'transition' ? 5.6 : effect === 'flow' ? 2.5 : 3.2
      // Limit hover asset size without changing the effect render.
      const playbackCrf = blackMotionOnly ? blackPlaybackCrf : effect === 'motionExtraction' ? 22 : 25
      const { temp, asset } = await encodeHover(renderPath, name, start, duration, playbackCrf)
      assert(!variants.some(variant => variant.effect === effect && variant.decodedSignature === asset.decodedSignature), `${name}: decoded frames match another detent`)
      const adjacentSsim = previous?.effect === effect ? adjacentSimilarity(join(out, previous.name), temp) : undefined
      await publishHover(temp, name)
      previous = { effect, name }
      variants.push({ effect, value, label: setting.label, options, start, ...asset, ...(adjacentSsim !== undefined ? { adjacentSsim } : {}) })
      console.log(`${name}: ${asset.frames} frames, ${asset.bytes} bytes${adjacentSsim !== undefined ? `, adjacent SSIM ${adjacentSsim}` : ''}`)
    }
    assert.deepEqual(errors, [])
    assert(requests.every(request => request.method === 'GET'))
    const renderer = {
      browser: manifest.browser, engineSourceSHA256, sourceSHA256,
      effectControlsSHA256: await hash(join(root, 'src/app/effectControls.ts')),
    }
    const previousVariants = previousManifest?.variants.filter(variant => !selectedIDs.includes(variant.effect)) ?? []
    const combined = previousManifest ?? { source: manifest.original, sdrSHA256, ...renderer }
    if (blackMotionOnly) combined.playbackCrf = blackPlaybackCrf
    if (previousManifest) {
      combined.effectRenderers = {
        ...previousManifest.effectRenderers,
        ...Object.fromEntries(selectedIDs.map(effect => [effect, renderer])),
      }
    }
    combined.variants = [...previousVariants, ...variants]
    await writeFile(manifestPath, JSON.stringify(combined, null, 2) + '\n')
    console.log(`Rendered ${variants.length} detents, ${variants.reduce((sum, asset) => sum + asset.bytes, 0)} bytes`)
  } finally { await rm(renderPath, { force: true }) }
}

async function renderGallery() {
  const priority = ['shuffle', 'bloom', 'flow', 'bloomBurst', 'stutter', 'sort', 'reverse', 'transition']
  for (const recipe of recipes.filter(recipe => !selectedIDs || selectedIDs.includes(recipe.id)).sort((a, b) => priority.indexOf(a.id) - priority.indexOf(b.id))) {
    const rawResult = join(work, `${recipe.id}-result.mp4`)
    const proofPath = join(work, `${recipe.id}-render.json`)
    let rendered
    try { rendered = JSON.parse(await readFile(proofPath, 'utf8')); assert.deepEqual(rendered.options, recipe.options); assert.equal(rendered.fingerprint, fingerprint(recipe.options)); assert.equal(rendered.resultSHA256, await hash(rawResult)); console.log(`Reusing ${recipe.id} real render`) } catch {
      console.log(`Rendering ${recipe.id} through actual current engine`)
      rendered = await page.evaluate(recipe => window.renderGalleryEffect(recipe), recipe)
      await writeFile(rawResult, Buffer.from(rendered.base64, 'base64'))
      if (rendered.reference) await writeFile(join(work, `${recipe.id}-reference.mp4`), Buffer.from(rendered.reference, 'base64'))
      delete rendered.base64; delete rendered.reference
      await writeFile(proofPath, JSON.stringify({ ...rendered, options: recipe.options, fingerprint: fingerprint(recipe.options), resultSHA256: await hash(rawResult) }, null, 2))
    }
    if (recipe.id === 'flow') { assert(rendered.gpuSupported); assert(rendered.phases.some(p => p.phase === 'Smearing'), 'Flow must run gpuDatamosh, never its codec fallback.') }
    const resultInfo = probe(rawResult), resultV = video(resultInfo), frameCount = Number(resultV.nb_read_frames), duration = frameCount / fps
    assert.equal(resultV.width, 640); assert.equal(resultV.height, 360)
    assert.equal(resultInfo.streams.filter(s => s.codec_type === 'audio').length, 0)
    assert(Math.abs(Number(resultV.duration) - duration) < 0.002, 'Gallery must preserve every rendered frame and its24fps duration.')
    const before = recipe.id === 'transition' ? join(work, 'transition-reference.mp4') : source
    const paired = join(work, `${recipe.id}-comparison.mp4`)
    const start = Math.max(0, Math.min(duration - 1, recipe.id === 'bloomBurst' ? rendered.peak.inputFrame / fps - 0.35 : recipe.previewStart))
    const previewDuration = Math.min(recipe.id === 'transition' ? 3.5 : 3, duration - start)
    const posterTime = recipe.posterTime ?? Math.min(duration - 1 / fps, start + (recipe.id === 'bloomBurst' ? 1.3 : 1.5))
    ff(['-i', before, '-i', rawResult, '-filter_complex', `[0:v]setpts=N/(24*TB),scale=640:360,setsar=1,tpad=stop_mode=clone:stop_duration=30[clean];[1:v]setpts=N/(24*TB),scale=640:360,setsar=1,setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709[effect];[clean][effect]hstack=inputs=2:shortest=1,setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709[v]`, '-map', '[v]', '-frames:v', String(frameCount), '-r', '24', '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '25', '-bf', '0', '-g', '48', '-pix_fmt', 'yuv420p', ...tags, '-map_metadata', '-1', '-movflags', '+faststart', paired])
    const preview = join(work, `${recipe.id}-preview.mp4`)
    ff(['-ss', String(start), '-i', rawResult, '-t', String(previewDuration), '-vf', 'scale=320:180,setsar=1,setpts=N/(24*TB),setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709', '-r', '24', '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '24', '-bf', '0', '-g', '24', '-pix_fmt', 'yuv420p', ...tags, '-map_metadata', '-1', '-movflags', '+faststart', preview])
    const poster = join(work, `${recipe.id}-poster.jpg`)
    ff(['-ss', String(posterTime), '-i', paired, '-filter_complex', '[0:v]split[a][b];[a]crop=320:360:0:0[a1];[b]crop=320:360:960:0[b1];[a1][b1]hstack=inputs=2[v]', '-map', '[v]', '-frames:v', '1', '-q:v', '2', poster])
    const comparisonAsset = await describe(paired, `/examples/effects/${recipe.id}-comparison.mp4`)
    const previewAsset = await describe(preview, `/examples/effects/${recipe.id}-preview.mp4`)
    assert.equal(comparisonAsset.frames, frameCount)
    const posterAsset = { file: `/examples/effects/${recipe.id}-poster.jpg`, bytes: (await stat(poster)).size, sha256: await hash(poster), time: posterTime, width: 640, height: 360 }
    // Keep only validated output files in the public directory.
    for (const path of [paired, preview]) await copyFile(path, join(out, basename(path)))
    if (recipe.id === 'shuffle') await copyFile(poster, join(out, 'poster.jpg'))
    manifest.effects.push({ id: recipe.id, name: recipe.name, setting: recipe.unit, options: recipe.options, renderMs: rendered.elapsedMs, phases: rendered.phases.map(p => p.phase), ...(rendered.peak ? { peakMotionFrame: rendered.peak } : {}), inputFrames: 250, outputFrames: frameCount, outputDuration: duration, beforePlayback: recipe.id === 'transition' ? manifest.comparison.transitionException : manifest.comparison.sourcePlayback, heldSourceFrames: recipe.id === 'transition' ? 0 : Math.max(0, frameCount - 250), previewStart: start, previewDuration, comparison: comparisonAsset, preview: previewAsset, posterTime, ...(recipe.id === 'shuffle' ? { poster: { ...posterAsset, file: '/examples/effects/poster.jpg' } } : {}) })
    await writeFile(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
    console.log(`Ready ${recipe.id}: ${frameCount}frames/${duration.toFixed(3)}s, pair${(comparisonAsset.bytes / 1e6).toFixed(2)}MB; still${poster}`)
  }
  assert.deepEqual(errors, [])
  assert(requests.every(request => request.method === 'GET'))
  manifest.network = { localOnly: true, requestCount: requests.length, methods: [...new Set(requests.map(request => request.method))] }
  await copyFile(join(work, 'shuffle-poster.jpg'), join(out, 'poster.jpg'))
  manifest.totalAssetBytes = manifest.effects.reduce((sum, effect) => sum + effect.comparison.bytes + effect.preview.bytes, 0) + (await stat(join(out, 'poster.jpg'))).size
  await writeFile(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  await writeFile(join(work, 'render-summary.json'), JSON.stringify({ work, output: out, totalAssetBytes: manifest.totalAssetBytes, browser: browser.version(), errors, network: manifest.network }, null, 2))
  console.log(JSON.stringify({ work, output: out, totalAssetBytes: manifest.totalAssetBytes }))
}

try {
  await page.goto(`http://127.0.0.1:${server.config.server.port}${fsURL(join(work, 'index.html'))}`)
  await page.waitForFunction(() => window.ready, { timeout: 60000 })
  await (compressionOnly ? renderCompression() : detentsOnly ? renderDetents() : renderGallery())
} finally { await browser.close(); await server.close() }

// VP9 copies for browsers without an H.264 decoder.
const fallbacks = spawnSync(process.execPath, [join(root, 'scripts/make-webm-fallbacks.mjs'), out], { stdio: 'inherit' })
assert.equal(fallbacks.status, 0, 'WebM fallbacks failed.')
