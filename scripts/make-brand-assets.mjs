// Generates the desktop icon family and Dock still from the transparent flower.
// The master already includes its safe margin: never trim, flatten or add a tile.
// Run: npm run brand (no additional icon assembly step needed).
import sharp from 'sharp'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = resolve(root, 'assets/brand/flower-transparent.png')
const iconsDir = resolve(root, 'src-tauri/icons')
const runFile = promisify(execFile)

async function writeIfChanged(path, data) {
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data)
  const previous = await readFile(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!previous?.equals(buffer)) await writeFile(path, buffer)
}

function canonicalIcns(data) {
  if (data.toString('ascii', 0, 4) !== 'icns' || data.readUInt32BE(4) !== data.length) {
    throw new Error('Invalid generated ICNS header.')
  }
  // The encoder stores the representations in a hash map. Normalize their
  // ordering so identical artwork always produces the same cache-busting name.
  const chunks = []
  for (let offset = 8; offset < data.length;) {
    if (offset + 8 > data.length) throw new Error('Truncated generated ICNS chunk.')
    const length = data.readUInt32BE(offset + 4)
    if (length < 8 || offset + length > data.length) throw new Error('Invalid generated ICNS chunk.')
    chunks.push(data.subarray(offset, offset + length))
    offset += length
  }
  chunks.sort(Buffer.compare)
  return Buffer.concat([data.subarray(0, 8), ...chunks])
}

async function desktopIcons() {
  const metadata = await sharp(SRC).metadata()
  const stats = await sharp(SRC).stats()
  if (metadata.width !== metadata.height || metadata.width < 1024 || !metadata.hasAlpha || stats.isOpaque) {
    throw new Error('The desktop icon master must be a square, transparent PNG at least 1024px wide.')
  }

  // Stage the Tauri output: its mobile variants are outside this desktop task.
  const temporary = await mkdtemp(join(tmpdir(), 'dmosh-brand-'))
  try {
    const { stdout, stderr } = await runFile(process.execPath, [
      resolve(root, 'node_modules/@tauri-apps/cli/tauri.js'),
      'icon', SRC, '--output', temporary,
    ], { cwd: root })
    if (stdout) process.stdout.write(stdout)
    if (stderr) process.stderr.write(stderr)

    for (const entry of await readdir(temporary, { withFileTypes: true })) {
      if (entry.isFile() && /\.(png|ico)$/.test(entry.name)) {
        await writeIfChanged(join(iconsDir, entry.name), await readFile(join(temporary, entry.name)))
      }
    }

    // Tauri preserves a configured ICNS basename and sets CFBundleIconFile to
    // that name before signing. A content hash avoids reusing an old cached icon.
    const icns = canonicalIcns(await readFile(join(temporary, 'icon.icns')))
    await writeIfChanged(join(iconsDir, 'icon.icns'), icns)
    const hash = createHash('sha256').update(icns).digest('hex').slice(0, 12)
    const name = `icon-${hash}.icns`
    await writeIfChanged(join(iconsDir, name), icns)
    const configPath = resolve(root, 'src-tauri/tauri.conf.json')
    const config = JSON.parse(await readFile(configPath, 'utf8'))
    if (!config.bundle.icon.some(path => path.endsWith('.icns'))) {
      throw new Error('Missing macOS ICNS entry in bundle.icon.')
    }
    config.bundle.icon = config.bundle.icon.map(path => path.endsWith('.icns') ? `icons/${name}` : path)
    await writeIfChanged(configPath, `${JSON.stringify(config, null, 2)}\n`)
    for (const entry of await readdir(iconsDir)) {
      if (/^icon-[a-f0-9]{12}\.icns$/.test(entry) && entry !== name) {
        await rm(join(iconsDir, entry))
      }
    }
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }

  // Exact shared rest frame for the native animation, using Sharp's Lanczos3.
  await writeIfChanged(resolve(root, 'assets/brand/dock-still.png'), await sharp(SRC).resize(256, 256).png().toBuffer())
}

async function dmgBackground() {
  // Rendered at 2x (1320×800) of the 660×400 DMG window for a crisp retina
  // background. Minimal + light, matching the web app: off-white, IBM Plex Mono
  // wordmark, a hairline rule, and one restrained arrow toward Applications.
  // Icons sit at (180,170) and (480,170) in window points → ×2 here.
  const svg = `
  <svg width="1320" height="800" xmlns="http://www.w3.org/2000/svg">
    <rect width="1320" height="800" fill="#fafafa"/>
    <text x="660" y="150" text-anchor="middle" font-family="'IBM Plex Mono','SF Mono',monospace" font-size="40" font-weight="600" fill="#171717" letter-spacing="4">dmosh</text>
    <line x1="600" y1="186" x2="720" y2="186" stroke="#e5e5e5" stroke-width="2"/>
    <text x="660" y="228" text-anchor="middle" font-family="'IBM Plex Sans','Helvetica Neue',sans-serif" font-size="22" fill="#9ca3af" letter-spacing="0.5">drag to Applications</text>
    <!-- one quiet arrow, app (360,340) → Applications (960,340) -->
    <g stroke="#d97757" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <line x1="556" y1="340" x2="772" y2="340"/>
      <polyline points="752,322 776,340 752,358"/>
    </g>
  </svg>`
  await sharp(Buffer.from(svg)).png().toFile(resolve(root, 'src-tauri/dmg-background.png'))
}

await desktopIcons()
// Preserve the existing installer artwork byte for byte; render only if absent.
try {
  await access(resolve(root, 'src-tauri/dmg-background.png'))
} catch (error) {
  if (error.code !== 'ENOENT') throw error
  await dmgBackground()
}
console.log('desktop brand assets written: src-tauri/icons, assets/brand/dock-still.png')
