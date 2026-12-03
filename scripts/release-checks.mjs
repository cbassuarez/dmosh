import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const RELEASE_PLATFORMS = {
  'darwin-aarch64': { host: 'darwin-arm64', bundle: 'app', suffix: '.app.tar.gz' },
  'windows-x86_64': { host: 'win32-x64', bundle: 'nsis', suffix: '-setup.exe' },
  'linux-x86_64': { host: 'linux-x64', bundle: 'appimage', suffix: '.AppImage' },
}

export function releaseVersion(tag, versions) {
  if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag ?? '')) throw new Error('Release tag must be a stable vMAJOR.MINOR.PATCH version')
  const version = tag.slice(1)
  if (versions.some((value) => value !== version)) throw new Error(`Tag ${tag} must match package.json, tauri.conf.json and src-tauri/Cargo.toml versions`)
  return version
}

export function assertNewerRelease(tag, latestTag) {
  releaseVersion(tag, [])
  if (!latestTag) return
  releaseVersion(latestTag, [])
  const proposed = tag.slice(1).split('.').map(BigInt)
  const current = latestTag.slice(1).split('.').map(BigInt)
  for (let index = 0; index < 3; index++) {
    if (proposed[index] > current[index]) return
    if (proposed[index] < current[index]) break
  }
  throw new Error(`Release ${tag} must be newer than the current public release ${latestTag}`)
}

export function assertRemoteAssetNames(actual, expected, { allowMissing = false } = {}) {
  const permitted = new Set(expected.map(({ name }) => name))
  const seen = new Set()
  for (const { name } of actual) {
    if (!permitted.has(name) || seen.has(name)) throw new Error(`Unexpected or duplicate asset in draft release: ${name}`)
    seen.add(name)
  }
  if (!allowMissing && seen.size !== permitted.size) throw new Error('Draft release is missing required assets')
}

export function releaseNotes(changelog, tag) {
  releaseVersion(tag, [])
  const lines = changelog.split(/\r?\n/)
  const start = lines.findIndex((line) => line.split(/\s+/)[1] === tag && line.startsWith('## '))
  if (start < 0) throw new Error(`CHANGELOG.md must contain release notes for ${tag}`)
  let end = lines.findIndex((line, index) => index > start && line.startsWith('## '))
  if (end < 0) end = lines.length
  const notes = lines.slice(start + 1, end).join('\n').trim()
  if (!notes) throw new Error(`CHANGELOG.md release notes for ${tag} are empty`)
  return notes
}

function assertInstallerVersion(name, version) {
  // The macOS updater archive is intentionally unversioned, but ordinary
  // installer names carry the Tauri version. Reject cached packages from an
  // older build instead of silently publishing them alongside this release.
  const versions = [...name.matchAll(/(?<!\d)(\d+\.\d+\.\d+)(?!\d)/g)].map((match) => match[1])
  if (versions.some((value) => value !== version)) throw new Error(`Installer filename version mismatch: ${name}; expected ${version}`)
}

export function readReleaseConfig(root, tag) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const base = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8'))
  const overlay = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.release.conf.json'), 'utf8'))
  const config = { ...base, ...overlay, bundle: { ...base.bundle, ...overlay.bundle }, plugins: { ...base.plugins, ...overlay.plugins } }
  const cargo = readFileSync(join(root, 'src-tauri/Cargo.toml'), 'utf8')
  const cargoVersion = cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1]
  const version = releaseVersion(tag, [pkg.version, config.version, cargoVersion])
  if (config.identifier !== 'art.dmosh.desktop') throw new Error('Changing the app identifier would strand existing activation and update state')
  if (config.bundle?.createUpdaterArtifacts !== true) throw new Error('Signed updater artifacts must be enabled')
  decodePublicKey(config.plugins?.updater?.pubkey)
  return { version, config }
}

export function decodePublicKey(key) {
  const decoded = decodeBase64(key, 'Updater public key').toString('utf8')
  const lines = decoded.trim().split(/\r?\n/)
  if (!lines[0]?.startsWith('untrusted comment:') || lines.length !== 2) throw new Error('Updater public key is not a minisign public key')
  const bytes = decodeBase64(lines[1], 'Minisign public key')
  if (bytes.length !== 42 || bytes.subarray(0, 2).toString() !== 'Ed') throw new Error('Updater public key has an invalid format')
  return decoded
}

function decodeBase64(value, label) {
  if (typeof value !== 'string' || !value.trim() || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.trim())) throw new Error(`${label} must contain base64 content`)
  const result = Buffer.from(value.trim(), 'base64')
  if (result.toString('base64').replace(/=+$/, '') !== value.trim().replace(/=+$/, '')) throw new Error(`${label} is not valid base64`)
  return result
}

export function decodeSignature(signature) {
  const decoded = decodeBase64(signature, 'Artifact signature').toString('utf8')
  const lines = decoded.trim().split(/\r?\n/)
  if (lines.length !== 4 || !lines[0].startsWith('untrusted comment:') || !lines[2].startsWith('trusted comment:')) throw new Error('Artifact signature is not a minisign signature')
  const bytes = decodeBase64(lines[1], 'Minisign signature')
  if (bytes.length !== 74 || !['Ed', 'ED'].includes(bytes.subarray(0, 2).toString()) || decodeBase64(lines[3], 'Global signature').length !== 64) throw new Error('Artifact signature has an invalid format')
  return decoded
}

export function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function bundleFiles(directory) {
  if (!existsSync(directory)) throw new Error(`Bundle directory does not exist: ${directory}`)
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isSymbolicLink()) throw new Error(`Unexpected symlink in release bundles: ${path}`)
    // App bundles and AppImage working trees contain normal internal symlinks;
    // only their packaged archives/installers belong in release assets.
    if (entry.isDirectory()) return /\.(app|AppDir)$/.test(entry.name) ? [] : bundleFiles(path)
    return /\.(dmg|exe|msi|AppImage|deb|rpm|tar\.gz)(\.sig)?$/.test(entry.name) ? [path] : []
  })
}

export function stageRelease({ root, tag, commit, platform, bundleDir, output }) {
  const { version } = readReleaseConfig(root, tag)
  const target = RELEASE_PLATFORMS[platform]
  if (!target) throw new Error(`Unsupported release platform: ${platform}`)
  if (!/^[a-f\d]{40}$/.test(commit ?? '')) throw new Error('Release commit must be a full git SHA')
  mkdirSync(output, { recursive: true })
  const artifacts = []
  const names = new Set()
  for (const source of bundleFiles(bundleDir)) {
    const name = basename(source)
    assertInstallerVersion(name, version)
    if (names.has(name)) throw new Error(`Duplicate release asset name: ${name}`)
    names.add(name)
    const size = statSync(source).size
    if (!size) throw new Error(`Empty release asset: ${name}`)
    copyFileSync(source, join(output, name))
    artifacts.push({ name, size, sha256: sha256(source) })
  }
  const updaterFiles = artifacts.filter(({ name }) => name.endsWith(target.suffix))
  if (updaterFiles.length !== 1) throw new Error(`Expected one ${target.suffix} updater for ${platform}, found ${updaterFiles.length}`)
  const name = updaterFiles[0].name
  if (!names.has(`${name}.sig`)) throw new Error(`Updater signature missing: ${name}.sig`)
  for (const artifact of artifacts.filter(({ name: asset }) => asset.endsWith('.sig'))) {
    if (!names.has(artifact.name.slice(0, -4))) throw new Error(`Signature has no matching bundle: ${artifact.name}`)
    decodeSignature(readFileSync(join(output, artifact.name), 'utf8').trim())
  }
  const metadata = { schema: 1, platform, bundle: target.bundle, version, tag, commit, artifacts, updater: name }
  writeFileSync(join(output, `release-${platform}.json`), `${JSON.stringify(metadata, null, 2)}\n`)
  return metadata
}

export function validateStagedRelease({ directory, tag, commit, repository, platforms = Object.keys(RELEASE_PLATFORMS) }) {
  if (!/^[A-Za-z\d_.-]+\/[A-Za-z\d_.-]+$/.test(repository ?? '')) throw new Error('Invalid release repository')
  releaseVersion(tag, [])
  const names = new Set()
  const assets = []
  const manifest = { version: tag.slice(1), notes: `dmosh ${tag}`, platforms: {} }
  for (const platform of platforms) {
    const target = RELEASE_PLATFORMS[platform]
    if (!target) throw new Error(`Unsupported release platform: ${platform}`)
    const metadataName = `release-${platform}.json`
    const metadata = JSON.parse(readFileSync(join(directory, metadataName), 'utf8'))
    if (metadata.schema !== 1 || metadata.platform !== platform || metadata.bundle !== target.bundle || metadata.tag !== tag || metadata.version !== tag.slice(1) || metadata.commit !== commit) throw new Error(`Release metadata mismatch for ${platform}`)
    if (!Array.isArray(metadata.artifacts) || !metadata.artifacts.length) throw new Error(`No artifacts for ${platform}`)
    const platformAssets = new Set()
    for (const asset of metadata.artifacts) {
      if (typeof asset.name !== 'string' || basename(asset.name) !== asset.name || asset.name.includes('\\') || !/^[\w.+-]+$/.test(asset.name)) throw new Error('Unsafe release asset filename')
      assertInstallerVersion(asset.name, tag.slice(1))
      if (names.has(asset.name)) throw new Error(`Duplicate release asset: ${asset.name}`)
      names.add(asset.name)
      platformAssets.add(asset.name)
      const path = join(directory, asset.name)
      if (!Number.isSafeInteger(asset.size) || asset.size <= 0 || statSync(path).size !== asset.size || !/^[a-f\d]{64}$/.test(asset.sha256) || sha256(path) !== asset.sha256) throw new Error(`Release artifact integrity mismatch: ${asset.name}`)
      assets.push({ ...asset, path })
    }
    if (typeof metadata.updater !== 'string' || !metadata.updater.endsWith(target.suffix) || !platformAssets.has(metadata.updater) || !platformAssets.has(`${metadata.updater}.sig`)) throw new Error(`Missing updater bundle/signature for ${platform}`)
    const signature = readFileSync(join(directory, `${metadata.updater}.sig`), 'utf8').trim()
    decodeSignature(signature)
    const entry = { url: `https://github.com/${repository}/releases/download/${tag}/${encodeURIComponent(metadata.updater)}`, signature }
    manifest.platforms[platform] = entry
    manifest.platforms[`${platform}-${target.bundle}`] = entry
    if (platform === 'windows-x86_64') {
      // Preserve installer kind for users who originally chose MSI. The base
      // key remains NSIS for clients predating bundle-specific updater keys.
      const installers = metadata.artifacts.filter(({ name }) => name.endsWith('.msi'))
      if (installers.length > 1) throw new Error('Multiple MSI updater installers are ambiguous')
      for (const installer of installers) {
        if (!platformAssets.has(`${installer.name}.sig`)) throw new Error('Published MSI installers require an updater signature')
        const msiSignature = readFileSync(join(directory, `${installer.name}.sig`), 'utf8').trim()
        decodeSignature(msiSignature)
        manifest.platforms[`${platform}-msi`] = { url: `https://github.com/${repository}/releases/download/${tag}/${encodeURIComponent(installer.name)}`, signature: msiSignature }
      }
    }
    assets.push({ name: metadataName, path: join(directory, metadataName), size: statSync(join(directory, metadataName)).size, sha256: sha256(join(directory, metadataName)) })
  }
  const permitted = new Set(assets.map(({ name }) => name))
  for (const name of readdirSync(directory)) if (!permitted.has(name)) throw new Error(`Unexpected staged release file: ${name}`)
  return { assets, manifest }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [command, ...args] = process.argv.slice(2)
    if (command === 'version') {
      const { version } = readReleaseConfig(process.cwd(), args[0])
      console.log(version)
    } else if (command === 'host') {
      if (RELEASE_PLATFORMS[args[0]]?.host !== `${process.platform}-${process.arch}`) throw new Error(`Runner host does not match ${args[0]}`)
    } else if (command === 'stage') {
      stageRelease({ root: process.cwd(), tag: args[0], commit: args[1], platform: args[2], bundleDir: resolve('target/release/bundle'), output: resolve('release-assets') })
    } else throw new Error('Usage: release-checks.mjs version TAG | host PLATFORM | stage TAG COMMIT PLATFORM')
  } catch (error) {
    console.error(`[release-check] ${error.message}`)
    process.exitCode = 1
  }
}
