// Rebuild the original synthetic About example through the actual browser UI.
// Start a dmosh preview first, then run:
// DMOSH_EXAMPLE_CHROMIUM=/path/to/chromium node scripts/make-about-example.mjs http://127.0.0.1:4187/
// Omit DMOSH_EXAMPLE_CHROMIUM when Playwright's default Chromium is installed.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const preview = new URL(process.argv[2] || 'http://127.0.0.1:4187/')
assert(['127.0.0.1', 'localhost', '[::1]'].includes(preview.hostname), 'Use a local dmosh preview.')
const outputDir = join(root, 'public/examples')
const evidenceDir = await mkdtemp(join(tmpdir(), 'dmosh-about-example-'))
await mkdir(outputDir, { recursive: true })
const sourcePath = join(outputDir, 'p-frame-source.mp4')
const resultPath = join(outputDir, 'p-frame-result.mp4')
const posterPath = join(outputDir, 'p-frame-result.jpg')

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  if (result.error) throw result.error
  assert.equal(result.status, 0, `${command} failed: ${result.stderr}`)
  return result.stdout.trim()
}

const sourceArgs = [
  '-hide_banner', '-loglevel', 'error', '-y',
  '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=15:duration=2',
  '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '22',
  '-pix_fmt', 'yuv420p', '-threads', '1', '-map_metadata', '-1',
  '-movflags', '+faststart', sourcePath,
]
run('ffmpeg', sourceArgs)

const browser = await chromium.launch({
  headless: true,
  ...(process.env.DMOSH_EXAMPLE_CHROMIUM ? { executablePath: process.env.DMOSH_EXAMPLE_CHROMIUM } : {}),
})
const browserVersion = browser.version()
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true })
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
let engineAssets
let onboardingDismissed = false
try {
  await page.goto(preview.href, { waitUntil: 'domcontentloaded' })
  const effectButton = page.getByRole('button', { name: 'P-frame duplication', exact: true, includeHidden: true })
  await effectButton.waitFor({ state: 'visible' })
  const startButton = page.getByRole('dialog').getByRole('button', { name: 'Start', exact: true })
  if (await startButton.isVisible()) {
    await page.screenshot({ path: join(evidenceDir, 'onboarding.png') })
    await startButton.click()
    onboardingDismissed = true
  }
  await effectButton.click()
  assert.equal(await page.getByRole('slider', { name: 'Amount', exact: true }).inputValue(), '0.7')
  assert.equal(await page.getByRole('slider', { name: 'Mosh start', exact: true }).inputValue(), '0')
  assert.equal(await page.getByRole('slider', { name: 'Mosh end', exact: true }).inputValue(), '100')
  // The custom Keep audio control has an inner mark only when enabled.
  assert.equal(await page.getByRole('button', { name: 'Keep audio', exact: true }).locator('span').count(), 1)
  engineAssets = await page.locator('script[src]').evaluateAll(scripts => scripts.map(script => new URL(script.src).pathname))
  await page.locator('input[type="file"]').first().setInputFiles(sourcePath)
  await page.screenshot({ path: join(evidenceDir, 'settings.png') })
  await page.getByRole('button', { name: 'Mosh', exact: true }).click()
  const downloadLink = page.locator('a[download]')
  await downloadLink.waitFor({ state: 'visible', timeout: 120_000 })
  const downloadEvent = page.waitForEvent('download')
  await downloadLink.click()
  const download = await downloadEvent
  await download.saveAs(resultPath)
  await page.screenshot({ path: join(evidenceDir, 'result.png') })
  assert.deepEqual(pageErrors, [], 'The browser reported a page error.')
} finally {
  await browser.close()
}

function probe(path) {
  return JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path]))
}
const sourceProbe = probe(sourcePath)
const resultProbe = probe(resultPath)
for (const path of [sourcePath, resultPath]) {
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-xerror', '-i', path, '-f', 'null', '-'])
}
const resultDuration = Number(resultProbe.format.duration)
const posterTime = Number((resultDuration / 2).toFixed(3))
run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(posterTime), '-i', resultPath, '-frames:v', '1', '-q:v', '3', posterPath])
run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '1', '-i', sourcePath, '-frames:v', '1', '-q:v', '3', join(evidenceDir, 'source-midpoint.jpg')])

async function describe(path, probeResult) {
  return {
    file: `/examples/${path.split('/').at(-1)}`,
    bytes: (await stat(path)).size,
    sha256: createHash('sha256').update(await readFile(path)).digest('hex'),
    ...Object.fromEntries(['duration', 'size'].map(key => [key, probeResult.format[key]])),
    video: probeResult.streams.filter(stream => stream.codec_type === 'video').map(({ codec_name, width, height, r_frame_rate, nb_frames }) => ({ codec_name, width, height, r_frame_rate, nb_frames })),
    audioStreams: probeResult.streams.filter(stream => stream.codec_type === 'audio').length,
  }
}
const manifest = {
  sourceCredit: "Original synthetic motion clip generated for dmosh with FFmpeg's testsrc2 test pattern; no third-party footage.",
  generator: 'scripts/make-about-example.mjs',
  sourceCommand: ['ffmpeg', ...sourceArgs.slice(0, -1), 'public/examples/p-frame-source.mp4'],
  renderMethod: 'Fresh isolated Chromium, file selected in the dmosh editor, full Mosh render downloaded without re-encoding.',
  uiSettings: { effect: 'P-frame duplication', amount: '70 smear', range: 'whole clip', keepAudio: false },
  engineOptions: { effect: 'bloom', intensity: 0.7, range: { start: 0, end: 1 }, keepAudio: false, maxDimension: 960 },
  browserVersion,
  engineAssets,
  onboardingDismissed,
  checkoutCommit: run('git', ['rev-parse', 'HEAD']),
  ffmpegVersion: run('ffmpeg', ['-version']).split('\n')[0],
  decodeCheck: 'Source and downloaded result both passed ffmpeg -xerror full decoding.',
  posterTime,
  source: await describe(sourcePath, sourceProbe),
  result: await describe(resultPath, resultProbe),
}
await writeFile(join(outputDir, 'p-frame-example.json'), `${JSON.stringify(manifest, null, 2)}\n`)
await writeFile(join(evidenceDir, 'source-probe.json'), `${JSON.stringify(sourceProbe, null, 2)}\n`)
await writeFile(join(evidenceDir, 'result-probe.json'), `${JSON.stringify(resultProbe, null, 2)}\n`)
console.log(JSON.stringify({ evidenceDir, manifest }, null, 2))
