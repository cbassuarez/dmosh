// The authored logo supplies every pixel; source footage supplies motion only.
// DMOSH_PYTHON must have OpenCV, NumPy and Pillow (versions recorded in manifest).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const assets = join(root, 'assets/brand')
const work = mkdtempSync(join(tmpdir(), 'dmosh-logo-datamosh-'))
const proof = join(work, 'proof')
const previews = join(work, 'preview-frames')
mkdirSync(previews)
const fps = 24
const count = 84
const size = 256
const stillPath = join(assets, 'dock-still.png')
const python = process.env.DMOSH_PYTHON || 'python3'
const ffmpeg = process.env.DMOSH_FFMPEG || 'ffmpeg'
const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (result.error || result.status !== 0) throw new Error(`${command} failed: ${result.error?.message ?? result.stderr.slice(-4000)}`)
  return result.stdout
}
function replace(path, bytes) {
  const temporary = `${path}.tmp-${process.pid}`
  writeFileSync(temporary, bytes)
  renameSync(temporary, path)
}

const master = join(assets, 'flower-transparent.png')
const expectedStill = await sharp(master).resize(size, size).png().toBuffer()
const stillBytes = readFileSync(stillPath)
const still = await sharp(stillBytes).ensureAlpha().raw().toBuffer()
assert.equal(still.length, size * size * 4)
assert(still.equals(await sharp(expectedStill).ensureAlpha().raw().toBuffer()), 'Run npm run brand before brand:dock: still must match the transparent master')
run(python, ['scripts/make-logo-datamosh.py', '--logo', stillPath, '--still', stillPath, '--donor', 'public/examples/flower-source.mp4', '--output', work, '--size', String(size)])
const prediction = JSON.parse(readFileSync(join(work, 'metadata.json'), 'utf8'))
assert.equal(prediction.frames, count)
assert.equal(prediction.fps, fps)
const pngs = []
for (let index = 0; index < count; index++) {
  const filename = `frame-${String(index).padStart(3, '0')}.png`
  // The I-frame refresh is the exact resting icon, with no fade/morph or
  // second image. Byte-identical holds also prevent antialiasing drift.
  const png = index < 10 || index >= 75 ? stillBytes : readFileSync(join(proof, filename))
  const info = await sharp(png).metadata()
  assert.equal(info.width, size)
  assert.equal(info.height, size)
  assert.equal(info.hasAlpha, true)
  pngs.push(png)
  writeFileSync(join(proof, filename), png)
  await sharp({ create: { width: size, height: size, channels: 3, background: '#202225' } })
    .composite([{ input: png }]).png().toFile(join(previews, filename))
}
const header = Buffer.alloc(16)
header.write('DMOSHDK1'); header.writeUInt32LE(count, 8); header.writeUInt32LE(fps, 12)
const chunks = [header]
for (const png of pngs) {
  const length = Buffer.alloc(4)
  length.writeUInt32LE(png.length)
  chunks.push(length, png)
}
const bank = Buffer.concat(chunks)
assert(bank.length < 64 * 1024 * 1024)
const config = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8'))
const icon = config.bundle.icon.find((path) => path.endsWith('.icns'))
assert(icon, 'A packaged macOS icon is required')
const manifest = {
  format: 'DMOSHDK1', size, fps, count, durationSeconds: count / fps,
  timeline: { logoHold: [0, 9], predictedLogo: [10, 69], damageHold: [70, 74], keyframeRefresh: [75, 83] },
  source: {
    file: 'public/examples/flower-source.mp4', sha256: hash(join(root, 'public/examples/flower-source.mp4')),
    credit: JSON.parse(readFileSync(join(root, 'public/examples/flower-example.json'), 'utf8')).credit,
    use: 'Motion donor only; no source-video image pixels are used in the icon.',
  },
  artwork: {
    file: 'assets/brand/flower-transparent.png', sha256: hash(master),
    original: 'assets/brand/source.png', originalSHA256: hash(join(assets, 'source.png')),
    preparation: 'Background removed from existing corrupted flower with imagegen; original preserved. No opaque tile, extra shadow or silhouette mask.',
  },
  prediction: { ...prediction, logo: 'assets/brand/dock-still.png', still: 'assets/brand/dock-still.png', donor: 'public/examples/flower-source.mp4', generatorSHA256: hash(join(root, 'scripts/make-logo-datamosh.py')) },
  bundleIcon: `src-tauri/${icon}`, bundleIconSHA256: hash(join(root, 'src-tauri', icon)),
  stillSHA256: hash(stillPath), bankSHA256: createHash('sha256').update(bank).digest('hex'),
  initialAndFinalHoldsByteIdenticalToStill: true,
  previewBackground: 'GIF retains palette transparency; MP4 preview is composited on #202225. Native PNG bank retains full alpha.',
}
run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(fps), '-i', join(proof, 'frame-%03d.png'), '-filter_complex', '[0:v]split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse=dither=sierra2_4a:alpha_threshold=96', '-loop', '-1', join(work, 'dock-preview.gif')])
run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(fps), '-i', join(previews, 'frame-%03d.png'), '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(work, 'dock-preview.mp4')])
const snapshots = [0, 10, 16, 22, 28, 34, 40, 46, 52, 58, 64, 69, 74, 75]
const items = []
for (let i = 0; i < snapshots.length; i++) {
  for (let background = 0; background < 2; background++) {
    const x = i % 7 * 160, y = (Math.floor(i / 7) + background * 2) * 186
    items.push({ input: await sharp({ create: { width: 160, height: 186, channels: 4, background: background ? '#ecece9' : '#202225' } }).png().toBuffer(), left: x, top: y })
    items.push({ input: await sharp(pngs[snapshots[i]]).resize(128, 128).toBuffer(), left: x + 16, top: y + 8 })
    items.push({ input: Buffer.from(`<svg width="160" height="24"><text x="8" y="17" font-size="11" font-family="monospace" fill="#989894">${snapshots[i]} / ${(snapshots[i] / fps).toFixed(2)}s</text></svg>`), left: x, top: y + 156 })
  }
}
await sharp({ create: { width: 1120, height: 744, channels: 4, background: '#202225' } }).composite(items).png().toFile(join(work, 'dock-contact-sheet.png'))
replace(join(assets, 'dock-motion.bin'), bank)
replace(join(assets, 'dock-motion.json'), `${JSON.stringify(manifest, null, 2)}\n`)
for (const name of ['dock-preview.gif', 'dock-preview.mp4', 'dock-contact-sheet.png']) copyFileSync(join(work, name), join(assets, name))
console.log(JSON.stringify({ work, proof, preview: join(assets, 'dock-preview.gif'), count, fps, durationSeconds: manifest.durationSeconds, bankSHA256: manifest.bankSHA256 }, null, 2))
