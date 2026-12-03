// This is the only job allowed to touch GitHub Releases. Build jobs produce
// immutable workflow artifacts; a complete, verified draft becomes public last.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { appendFileSync, createReadStream, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { assertNewerRelease, assertRemoteAssetNames, decodePublicKey, decodeSignature, readReleaseConfig, releaseNotes, RELEASE_PLATFORMS, sha256, validateStagedRelease } from './release-checks.mjs'

const repository = process.env.GITHUB_REPOSITORY
const token = process.env.GH_TOKEN
const tag = process.env.RELEASE_TAG
const commit = process.env.RELEASE_COMMIT
const only = process.env.RELEASE_ONLY || 'all'
const root = process.cwd()

function requireContext() {
  if (!/^[A-Za-z\d_.-]+\/[A-Za-z\d_.-]+$/.test(repository ?? '') || !token) throw new Error('GITHUB_REPOSITORY and GH_TOKEN are required')
  if (!/^[a-f\d]{40}$/.test(commit ?? '')) throw new Error('RELEASE_COMMIT must be a full git SHA')
}

async function request(path, { method = 'GET', body, headers = {}, allowMissing = false, timeout = 120_000 } = {}) {
  const url = new URL(path, 'https://api.github.com')
  if (!['api.github.com', 'uploads.github.com'].includes(url.hostname) || url.protocol !== 'https:') throw new Error('Refusing unexpected GitHub API host')
  const response = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...headers },
    body,
    ...(body && typeof body !== 'string' ? { duplex: 'half' } : {}),
    signal: AbortSignal.timeout(timeout),
  })
  if (allowMissing && response.status === 404) return null
  if (!response.ok) {
    const detail = await response.json().catch(() => null)
    const message = typeof detail?.message === 'string' ? ` (${detail.message.slice(0, 300)})` : ''
    throw new Error(`GitHub ${method} ${url.pathname} failed: HTTP ${response.status}${message}`)
  }
  return response
}

// Release creation must use an existing, verified tag. Supplying an unused
// target_commitish can require workflow-write permission for an older commit.
async function assertRemoteTagCommit() {
  const response = await request(`/repos/${repository}/git/ref/tags/${tag}`)
  let object = (await response.json()).object
  const visited = new Set()
  while (object?.type === 'tag') {
    if (!/^[a-f\d]{40}$/.test(object.sha) || visited.has(object.sha)) throw new Error('Invalid or cyclic annotated release tag')
    visited.add(object.sha)
    const annotation = await request(`/repos/${repository}/git/tags/${object.sha}`)
    object = (await annotation.json()).object
  }
  if (object?.type !== 'commit' || object.sha !== commit) throw new Error('Remote release tag does not match the verified build commit')
}

async function getRelease() {
  const response = await request(`/repos/${repository}/releases/tags/${tag}`, { allowMissing: true })
  if (response) return response.json()
  // The by-tag endpoint excludes drafts. Authenticated listing is required
  // to resume a partially uploaded draft instead of creating another one.
  for (let page = 1; ; page++) {
    const list = await request(`/repos/${repository}/releases?per_page=100&page=${page}`)
    const releases = await list.json()
    const existing = releases.find((release) => release.tag_name === tag)
    if (existing) return existing
    if (releases.length < 100) return null
  }
}

async function assertLatestVersion() {
  if (only !== 'all') return
  const response = await request(`/repos/${repository}/releases/latest`, { allowMissing: true })
  const latest = response ? await response.json() : null
  assertNewerRelease(tag, latest?.tag_name)
}

function assertDraft(release) {
  if (release && !release.draft) throw new Error(`Release ${tag} is already public. Published release assets are immutable; use a new version.`)
}

function selection() {
  const keys = { macos: 'darwin-aarch64', windows: 'windows-x86_64', linux: 'linux-x86_64' }
  if (only === 'all') return Object.keys(RELEASE_PLATFORMS)
  if (!keys[only]) throw new Error(`Unsupported platform selection: ${only}`)
  return [keys[only]]
}

function verifySignatures(assets, publicKey) {
  const directory = mkdtempSync(join(tmpdir(), 'dmosh-release-verify-'))
  try {
    const publicPath = join(directory, 'updater.pub')
    writeFileSync(publicPath, decodePublicKey(publicKey))
    const byName = new Map(assets.map((asset) => [asset.name, asset]))
    for (const asset of assets.filter(({ name }) => name.endsWith('.sig'))) {
      const bundle = byName.get(asset.name.slice(0, -4))
      if (!bundle) throw new Error(`Missing signed bundle for ${asset.name}`)
      const signaturePath = join(directory, 'artifact.minisig')
      writeFileSync(signaturePath, decodeSignature(readFileSync(asset.path, 'utf8').trim()))
      const result = spawnSync('minisign', ['-Vm', bundle.path, '-p', publicPath, '-x', signaturePath], { encoding: 'utf8' })
      if (result.error || result.status !== 0) throw new Error(`Cryptographic updater signature verification failed for ${bundle.name}; check the configured public/private key pair`)
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

async function listAssets(id) {
  const assets = []
  for (let page = 1; ; page++) {
    const response = await request(`/repos/${repository}/releases/${id}/assets?per_page=100&page=${page}`)
    const batch = await response.json()
    assets.push(...batch)
    if (batch.length < 100) return assets
  }
}

async function validateRemoteAsset(actual, expected) {
  if (!actual || actual.state !== 'uploaded' || actual.size !== expected.size) throw new Error(`Uploaded release asset missing/incomplete: ${expected.name}`)
  if (actual.digest) {
    if (actual.digest !== `sha256:${expected.sha256}`) throw new Error(`Uploaded release asset checksum mismatch: ${expected.name}`)
    return
  }
  // Older GitHub responses do not include an asset digest. Re-download using
  // authenticated API access while the release is still a private draft.
  const response = await request(`/repos/${repository}/releases/assets/${actual.id}`, { headers: { Accept: 'application/octet-stream' }, timeout: 600_000 })
  const hash = createHash('sha256')
  for await (const chunk of response.body) hash.update(chunk)
  if (hash.digest('hex') !== expected.sha256) throw new Error(`Uploaded release asset checksum mismatch: ${expected.name}`)
}

async function main() {
  requireContext()
  const { config } = readReleaseConfig(root, tag)
  await assertRemoteTagCommit()
  const notes = releaseNotes(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), tag)
  const platforms = selection()
  assertDraft(await getRelease())
  await assertLatestVersion()
  if (process.argv[2] === 'plan') {
    if (!process.env.TAURI_SIGNING_PRIVATE_KEY) throw new Error('TAURI_SIGNING_PRIVATE_KEY must be configured before starting a release')
    const runners = { 'darwin-aarch64': 'macos-15', 'windows-x86_64': 'windows-latest', 'linux-x86_64': 'ubuntu-22.04' }
    const matrix = { include: platforms.map((platform) => ({ platform, os: runners[platform] })) }
    if (!process.env.GITHUB_OUTPUT) throw new Error('GITHUB_OUTPUT is required for the release plan')
    appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify(matrix)}\ntag=${tag}\ncommit=${commit}\nonly=${only}\n`)
    console.log(`Validated ${tag} at ${commit}; building ${platforms.join(', ')}`)
    return
  }
  if (process.argv[2] !== 'publish') throw new Error('Usage: release-publish.mjs plan|publish')
  const directory = resolve('release-assets')
  const { assets, manifest } = validateStagedRelease({ directory, tag, commit, repository, platforms })
  manifest.notes = notes
  verifySignatures(assets, config.plugins.updater.pubkey)
  if (only === 'all') {
    manifest.pub_date = new Date().toISOString()
    const path = join(directory, 'latest.json')
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`)
    assets.push({ name: 'latest.json', path, size: statSync(path).size, sha256: sha256(path) })
  }
  let release = await getRelease()
  assertDraft(release)
  if (!release) {
    await assertRemoteTagCommit()
    const response = await request(`/repos/${repository}/releases`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tag_name: tag, name: `dmosh ${tag}`, draft: true, prerelease: false, body: `Prebuilt **dmosh desktop** — macOS (Apple Silicon), Windows (x64), Linux (x64).\n\n${notes}\n\nStarts as a free trial; activate with a license key from https://dmosh.com/buy/ — or build it yourself, it is open source.\n\nUsers on 0.2.1 or earlier must manually install an updater-enabled release once. Future updates are available in-app. Official update packages include the native engine and FFmpeg.\n\nmacOS signing and notarization depend on configured Apple credentials. Ad-hoc builds may require System Settings → Privacy & Security → Open Anyway on first launch.\n\nBuild commit: ${commit}` }) })
    release = await response.json()
  }
  const existing = await listAssets(release.id)
  if (only === 'all') assertRemoteAssetNames(existing, assets, { allowMissing: true })
  for (const asset of assets) {
    assertDraft(await getRelease())
    const previous = existing.find(({ name }) => name === asset.name)
    if (previous && previous.size === asset.size && previous.digest === `sha256:${asset.sha256}`) continue
    if (previous) await request(`/repos/${repository}/releases/assets/${previous.id}`, { method: 'DELETE' })
    const upload = new URL(release.upload_url.split('{')[0])
    upload.searchParams.set('name', asset.name)
    await request(upload.href, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(asset.size) }, body: createReadStream(asset.path), timeout: 600_000 })
    console.log(`Uploaded ${asset.name}`)
  }
  const uploaded = await listAssets(release.id)
  if (only === 'all') assertRemoteAssetNames(uploaded, assets)
  for (const asset of assets) await validateRemoteAsset(uploaded.find(({ name }) => name === asset.name), asset)
  assertDraft(await getRelease())
  if (only !== 'all') {
    console.log(`Verified ${platforms.join(', ')} assets in draft ${tag}. A complete all-platform run is required to publish.`)
    return
  }
  await assertRemoteTagCommit()
  await assertLatestVersion()
  await request(`/repos/${repository}/releases/${release.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ draft: false, prerelease: false, make_latest: 'true' }) })
  console.log(`Published complete, signature-verified release ${tag}`)
}

main().catch((error) => {
  console.error(`[release] ${error.message}`)
  process.exitCode = 1
})
