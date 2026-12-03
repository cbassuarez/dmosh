// Tauri's beforeBundleCommand runs this before the app is assembled and signed.
// Custom macOS.files are copied verbatim, so sign the nested plug-in here first.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const target = process.env.TAURI_ENV_TARGET_TRIPLE
if (process.platform !== 'darwin' || (target && !target.endsWith('-apple-darwin'))) {
  console.log('Dock tile plug-in: skipped for non-macOS target')
  process.exit(0)
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tauriDir = join(root, 'src-tauri')
const output = join(tauriDir, 'generated/dock-plugin')
const pluginName = 'DmoshDockTile.docktileplugin'
const config = JSON.parse(await readFile(join(tauriDir, 'tauri.conf.json'), 'utf8'))
const identity = process.env.APPLE_SIGNING_IDENTITY?.trim() || config.bundle.macOS?.signingIdentity?.trim() || '-'

function run(command, args, capture = false) {
  return execFileSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'],
  })
}

// Credential-bearing subprocess failures must never include their arguments,
// stdout or stderr in thrown errors or CI logs.
function runPrivate(command, args, step) {
  try {
    execFileSync(command, args, { cwd: root, stdio: 'ignore' })
  } catch {
    throw new Error(`Dock tile plug-in: ${step} failed.`)
  }
}

await mkdir(output, { recursive: true })
const staging = await mkdtemp(join(output, '.staging-'))
let temporaryKeychain = null
try {
  const plugin = join(staging, pluginName)
  const contents = join(plugin, 'Contents')
  await mkdir(join(contents, 'MacOS'), { recursive: true })
  await mkdir(join(contents, 'Resources'), { recursive: true })
  await copyFile(join(tauriDir, 'dock-tile/Info.plist'), join(contents, 'Info.plist'))
  const icon = config.bundle.icon.find(path => path.endsWith('.icns'))
  if (!icon) throw new Error('No macOS ICNS configured for the Dock tile plug-in.')
  await copyFile(resolve(tauriDir, icon), join(contents, 'Resources/flower.icns'))

  const sdk = run('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path'], true).trim()
  run('/usr/bin/xcrun', [
    '--sdk', 'macosx', 'clang', '-bundle', '-fobjc-arc', '-Wall', '-Wextra', '-Werror',
    '-arch', 'arm64', '-arch', 'x86_64', '-isysroot', sdk,
    '-mmacosx-version-min=11.0', '-framework', 'AppKit',
    join(tauriDir, 'dock-tile/DmoshDockTile.m'),
    '-o', join(contents, 'MacOS/DmoshDockTile'),
  ])
  run('/usr/bin/plutil', ['-lint', join(contents, 'Info.plist')])

  // Tauri imports APPLE_CERTIFICATE later, while signing the assembled app. The
  // plug-in must be signed beforehand, so use a private temporary keychain here.
  // Never change the user's keychain search list, default or lock settings.
  const certificate = process.env.APPLE_CERTIFICATE
  const certificatePassword = process.env.APPLE_CERTIFICATE_PASSWORD
  const keychainArgs = []
  if (certificate) {
    if (certificatePassword === undefined || identity === '-') {
      throw new Error('Dock tile plug-in: APPLE_CERTIFICATE requires APPLE_CERTIFICATE_PASSWORD and a real APPLE_SIGNING_IDENTITY.')
    }
    const certificatePath = join(staging, 'certificate.p12')
    const keychainPath = join(staging, 'signing.keychain-db')
    const password = randomBytes(32).toString('base64url')
    await chmod(staging, 0o700)
    await writeFile(certificatePath, Buffer.from(certificate, 'base64'), { mode: 0o600 })
    runPrivate('/usr/bin/security', ['create-keychain', '-p', password, keychainPath], 'temporary keychain creation')
    temporaryKeychain = keychainPath
    await chmod(keychainPath, 0o600)
    runPrivate('/usr/bin/security', ['unlock-keychain', '-p', password, keychainPath], 'temporary keychain unlock')
    runPrivate('/usr/bin/security', [
      'import', certificatePath, '-k', keychainPath, '-f', 'pkcs12',
      '-P', certificatePassword, '-T', '/usr/bin/codesign',
    ], 'certificate import')
    runPrivate('/usr/bin/security', [
      'set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:', '-s', '-k', password, keychainPath,
    ], 'signing key access setup')
    keychainArgs.push('--keychain', keychainPath)
  }
  const signingArgs = ['--force', '--sign', identity]
  if (identity === '-') {
    signingArgs.push('--timestamp=none')
  } else {
    signingArgs.push('--options', 'runtime', '--timestamp')
  }
  runPrivate('/usr/bin/codesign', [...signingArgs, ...keychainArgs, plugin], 'code signing')
  run('/usr/bin/codesign', ['--verify', '--strict', '--verbose=2', plugin])
  const destination = join(output, pluginName)
  await rm(destination, { recursive: true, force: true })
  await rename(plugin, destination)
  console.log('Dock tile plug-in prepared and signed (arm64 + x86_64)')
} finally {
  try {
    if (temporaryKeychain) {
      runPrivate('/usr/bin/security', ['delete-keychain', temporaryKeychain], 'temporary keychain cleanup')
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
