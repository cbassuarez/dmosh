// VP9 copies of the H.264 example clips, for browsers that ship without an
// H.264 decoder (stock CEF and other Chromium builds without proprietary codecs).
// Pages keep the MP4 first and pick the WebM only when H.264 is unavailable.
// node scripts/make-webm-fallbacks.mjs [file.mp4 | directory ...]
// Defaults to public/examples/effects. A WebM newer than its MP4 is kept.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { readdir, stat, rename, rm } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const targets = process.argv.slice(2).map(path => resolve(path))
if (!targets.length) targets.push(join(root, 'public/examples/effects'))

async function collect(path) {
  if (!(await stat(path)).isDirectory()) return path.endsWith('.mp4') ? [path] : []
  const entries = await readdir(path, { withFileTypes: true })
  return (await Promise.all(entries.map(entry => collect(join(path, entry.name))))).flat()
}

async function fresh(mp4, webm) {
  try { return (await stat(webm)).mtimeMs >= (await stat(mp4)).mtimeMs } catch { return false }
}

function frames(path) {
  const probe = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', path], { encoding: 'utf8' })
  assert.equal(probe.status, 0, probe.stderr)
  return Number.parseInt(probe.stdout, 10) // Some MP4s print a trailing field separator.
}

function encode(mp4, webm) {
  // CRF 30 keeps SSIM ≈ 0.985 against the MP4 at a similar size. Tags match the sources.
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', mp4, '-map', '0:v:0', '-an',
    '-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-deadline', 'good', '-cpu-used', '2', '-row-mt', '1',
    '-g', '48', '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-color_range', 'tv', '-map_metadata', '-1', webm]
  return new Promise((done, fail) => {
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'inherit', 'inherit'] })
    child.on('error', fail)
    child.on('exit', code => code === 0 ? done() : fail(new Error(`ffmpeg exited ${code} for ${mp4}`)))
  })
}

const clips = (await Promise.all(targets.map(collect))).flat().sort()
const queue = [], failures = []
for (const mp4 of clips) {
  await rm(mp4.replace(/\.mp4$/, '.partial.webm'), { force: true }) // Left by an interrupted run.
  const webm = mp4.replace(/\.mp4$/, '.webm')
  if (!(await fresh(mp4, webm))) queue.push({ mp4, webm })
}
let made = 0
async function worker() {
  for (let job = queue.shift(); job; job = queue.shift()) {
    const temp = job.webm.replace(/\.webm$/, '.partial.webm')
    try {
      await encode(job.mp4, temp)
      assert.equal(frames(temp), frames(job.mp4), `${job.webm}: frame count differs from the MP4`)
      await rename(temp, job.webm)
    } catch (error) { await rm(temp, { force: true }); failures.push(error); continue }
    made++
    console.log(`${job.webm.slice(root.length + 1)} ${(await stat(job.webm)).size} bytes`)
  }
}
await Promise.all(Array.from({ length: Math.max(1, Math.min(4, availableParallelism() >> 1)) }, worker))
console.log(`Made ${made} WebM fallbacks; ${clips.length - made - failures.length} already current.`)
for (const error of failures) console.error(error.message)
if (failures.length) process.exitCode = 1
