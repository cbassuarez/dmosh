// Fetch a static ffmpeg for the host platform and place it where Tauri's
// `externalBin` expects it: src-tauri/binaries/ffmpeg-<target-triple>. Run before
// `tauri dev` / `tauri build`. The binaries are gitignored (fetched, not vendored).
//
// We distribute directly (not the App Store), so GPL static builds (with x264)
// are fine. macOS has no single reliable static-build URL across arches, so on
// macOS we fall back to copying the system ffmpeg for LOCAL dev — that binary is
// NOT portable; CI/release on macOS must drop in a real static build.
import { execFileSync, execSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, copyFileSync, chmodSync, rmSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir, platform, arch } from 'node:os'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = resolve(root, 'src-tauri/binaries')
const isRelease = process.env.DMOSH_RELEASE === '1'

function verifyPortableBinary(path) {
  if (!isRelease) return
  // A cached or explicitly supplied binary must meet the same requirements as
  // a downloaded binary. Never ship a local Homebrew/MacPorts dependency.
  execFileSync(path, ['-hide_banner', '-version'], { stdio: 'ignore', timeout: 30_000 })
  const encoders = execFileSync(path, ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 30_000 })
  if (!/\bmpeg4\b/.test(encoders) || !/\blibx264\b/.test(encoders)) throw new Error('Release ffmpeg must provide mpeg4 and libx264 encoders')
  if (platform() === 'darwin') {
    const libraries = execFileSync('otool', ['-L', path], { encoding: 'utf8' }).split('\n').slice(1).map((line) => line.trim().split(' ')[0]).filter(Boolean)
    if (libraries.some((library) => !library.startsWith('/usr/lib/') && !library.startsWith('/System/Library/'))) throw new Error('Release ffmpeg links to non-system macOS libraries')
  }
  // The release matrix exercises the binary it will ship, regardless of the
  // version available on the runner's PATH.
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `DMOSH_FFMPEG=${path}\n`)
}

function installed(source) {
  copyFileSync(source, dest)
  chmodSync(dest, 0o755)
  try {
    verifyPortableBinary(dest)
  } catch (error) {
    rmSync(dest, { force: true })
    throw error
  }
}

const TRIPLES = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'win32-x64': 'x86_64-pc-windows-msvc',
}

// Reliable static GPL (with x264) builds per host. macOS arm64 uses martin-riedl's
// static build; macOS x64 uses evermeet; win/linux use BtbN. Each is effectively
// static (only system frameworks/libs), so the bundled app is portable.
const DOWNLOADS = {
  'darwin-arm64': {
    url: 'https://ffmpeg.martin-riedl.de/redirect/latest/macos/arm64/release/ffmpeg.zip',
    inner: 'ffmpeg',
  },
  'darwin-x64': {
    url: 'https://evermeet.cx/ffmpeg/getrelease/ffmpeg/zip',
    inner: 'ffmpeg',
  },
  'linux-x64': {
    url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz',
    inner: 'ffmpeg', // basename of the binary inside the archive
  },
  'win32-x64': {
    url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
    inner: 'ffmpeg.exe',
  },
}

const key = `${platform()}-${arch()}`
const triple = TRIPLES[key]
if (!triple) {
  console.error(`[ffmpeg-sidecar] unsupported host ${key}`)
  process.exit(1)
}
const ext = platform() === 'win32' ? '.exe' : ''
const dest = join(outDir, `ffmpeg-${triple}${ext}`)
mkdirSync(outDir, { recursive: true })

// CI / release: drop in an exact static binary. This is the correct path on
// macOS (no stable static-build URL across arches) — e.g. a static arm64 build
// from osxexperts.net or one you build yourself. An explicit override always
// takes priority over a previously cached developer binary.
const override = process.env.DMOSH_FFMPEG_BIN
if (override) {
  if (!existsSync(override)) {
    console.error(`[ffmpeg-sidecar] DMOSH_FFMPEG_BIN does not exist: ${override}`)
    process.exit(1)
  }
  if (resolve(override) === resolve(dest)) verifyPortableBinary(dest)
  else installed(override)
  console.log(`[ffmpeg-sidecar] used DMOSH_FFMPEG_BIN → ${dest}`)
  process.exit(0)
}

if (existsSync(dest)) {
  verifyPortableBinary(dest)
  console.log(`[ffmpeg-sidecar] present: ${dest}`)
  process.exit(0)
}

function fromSystem() {
  if (isRelease) throw new Error('Release ffmpeg download failed; system-ffmpeg fallback is forbidden. Supply a portable DMOSH_FFMPEG_BIN or retry the download.')
  try {
    const sys = execSync(platform() === 'win32' ? 'where ffmpeg' : 'command -v ffmpeg').toString().trim().split('\n')[0]
    copyFileSync(sys, dest)
    chmodSync(dest, 0o755)
    console.log(`[ffmpeg-sidecar] copied system ffmpeg → ${dest} (LOCAL DEV ONLY)`)
    console.warn(
      '[ffmpeg-sidecar] NOTE: a system ffmpeg is NOT portable (it links to local dylibs).\n' +
        '                 For a release build, set DMOSH_FFMPEG_BIN to a STATIC ffmpeg binary.',
    )
  } catch {
    console.error('[ffmpeg-sidecar] no static build fetched and no system ffmpeg found. Install ffmpeg or add a static binary at:', dest)
    process.exit(1)
  }
}

async function download(url, file) {
  const res = await fetch(url, { signal: AbortSignal.timeout(180_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  const { writeFileSync } = await import('node:fs')
  writeFileSync(file, buf)
}

const dl = DOWNLOADS[key]
if (!dl) {
  // macOS (no stable static URL) → local dev fallback.
  fromSystem()
  process.exit(0)
}

// Recursive file search (cross-platform; Windows has no Unix `find`).
function findFile(dir, name) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry)
    if (statSync(p).isDirectory()) {
      const hit = findFile(p, name)
      if (hit) return hit
    } else if (entry === name) {
      return p
    }
  }
  return null
}

const work = join(tmpdir(), `ffmpeg-dl-${Date.now()}`)
mkdirSync(work, { recursive: true })
try {
  // win/macOS archives are zip, linux is tar.xz. `tar` (bsdtar on win/macOS)
  // extracts both, so we avoid `unzip` which isn't present on Windows runners.
  const isZip = key.includes('win') || key.includes('darwin')
  const archive = join(work, isZip ? 'ff.zip' : 'ff.tar.xz')
  console.log(`[ffmpeg-sidecar] downloading ${dl.url}`)
  await download(dl.url, archive)
  execSync(`tar -xf "${archive}" -C "${work}"`, { stdio: 'ignore' })
  const found = findFile(work, dl.inner)
  if (!found) throw new Error(`${dl.inner} not found in archive`)
  installed(found)
  console.log(`[ffmpeg-sidecar] installed static ffmpeg → ${dest}`)
} catch (e) {
  if (isRelease) throw e
  console.warn(`[ffmpeg-sidecar] download failed (${e.message}); falling back to system ffmpeg`)
  fromSystem()
} finally {
  rmSync(work, { recursive: true, force: true })
}
