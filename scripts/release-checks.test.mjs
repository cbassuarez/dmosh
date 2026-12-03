import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertNewerRelease, assertRemoteAssetNames, decodePublicKey, decodeSignature, RELEASE_PLATFORMS, releaseNotes, releaseVersion, stageRelease, validateStagedRelease } from './release-checks.mjs'

const directories = []
const tag = 'v0.2.2'
const commit = 'a'.repeat(40)
const publicBytes = Buffer.concat([Buffer.from('Ed'), Buffer.alloc(40)])
const publicKey = Buffer.from(`untrusted comment: test public key\n${publicBytes.toString('base64')}\n`).toString('base64')
const signatureBytes = Buffer.concat([Buffer.from('ED'), Buffer.alloc(72)])
const minisign = `untrusted comment: test signature\n${signatureBytes.toString('base64')}\ntrusted comment: timestamp:1\n${Buffer.alloc(64).toString('base64')}\n`
const signature = Buffer.from(minisign).toString('base64')

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dmosh-release-test-'))
  directories.push(root)
  mkdirSync(join(root, 'src-tauri'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '0.2.2' }))
  writeFileSync(join(root, 'src-tauri/Cargo.toml'), '[package]\nversion = "0.2.2"\n')
  writeFileSync(join(root, 'src-tauri/tauri.conf.json'), JSON.stringify({ version: '0.2.2', identifier: 'art.dmosh.desktop', bundle: { createUpdaterArtifacts: true }, plugins: { updater: { pubkey: publicKey } } }))
  writeFileSync(join(root, 'src-tauri/tauri.release.conf.json'), JSON.stringify({ bundle: { createUpdaterArtifacts: true } }))
  const output = join(root, 'release-assets')
  for (const [platform, target] of Object.entries(RELEASE_PLATFORMS)) {
    const bundleDir = join(root, platform)
    mkdirSync(bundleDir)
    const name = `dmosh${target.suffix}`
    writeFileSync(join(bundleDir, name), `${platform} updater bytes`)
    writeFileSync(join(bundleDir, `${name}.sig`), signature)
    stageRelease({ root, tag, commit, platform, bundleDir, output })
  }
  const options = { directory: output, tag, commit, repository: 'cbassuarez/dmosh' }
  return { root, output, options }
}

function changeMetadata(output, platform, mutate) {
  const path = join(output, `release-${platform}.json`)
  const metadata = JSON.parse(readFileSync(path, 'utf8'))
  mutate(metadata)
  writeFileSync(path, JSON.stringify(metadata))
}

afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

describe('stable release identity', () => {
  it('requires all bundled versions to match the tag', () => {
    expect(releaseVersion(tag, ['0.2.2', '0.2.2', '0.2.2'])).toBe('0.2.2')
    expect(() => releaseVersion(tag, ['0.2.2', '0.2.1'])).toThrow('must match')
  })
  it.each(['main', 'v0.2.2-beta.1', 'v01.2.2', 'v0.2.2;echo', '../v0.2.2', '0.2.2'])('rejects unsafe/nonstable tag %s', (value) => {
    expect(() => releaseVersion(value, [])).toThrow('stable')
  })
  it('does not promote a downgrade or republish the current version', () => {
    expect(() => assertNewerRelease('v0.2.2', 'v0.2.1')).not.toThrow()
    expect(() => assertNewerRelease('v0.10.0', 'v0.9.9')).not.toThrow()
    expect(() => assertNewerRelease('v0.2.2', 'v0.3.0')).toThrow('must be newer')
    expect(() => assertNewerRelease('v0.2.2', 'v0.2.2')).toThrow('must be newer')
  })
  it('publishes only the notes belonging to the release tag', () => {
    const changelog = '# Changelog\n\n## v0.3.0 - Unreleased\n\n- Future\n\n## v0.2.2 - 2026-12-02\n\n- This release\n\n## v0.2.1\n\n- Older\n'
    expect(releaseNotes(changelog, tag)).toBe('- This release')
    expect(() => releaseNotes(changelog, 'v1.0.0')).toThrow('must contain')
    expect(() => releaseNotes('## v0.2.2\n\n## v0.2.1\n- Older', tag)).toThrow('empty')
  })
})

describe('release signing formats', () => {
  it('decodes Tauri base64-wrapped minisign files for the standard verifier', () => {
    expect(decodePublicKey(publicKey)).toContain(publicBytes.toString('base64'))
    expect(decodeSignature(signature)).toBe(minisign)
  })
  it.each(['', 'not-a-key', 'https://example.com/key.sig', Buffer.from('bad').toString('base64')])('rejects invalid signature data %s', (value) => {
    expect(() => decodeSignature(value)).toThrow()
  })
  it('rejects incorrectly sized signatures', () => {
    expect(() => decodeSignature(Buffer.from(minisign.replace(Buffer.alloc(64).toString('base64'), 'AAAA')).toString('base64'))).toThrow('invalid format')
  })
})

describe('release bundle staging', () => {
  it('stages the Linux installer without traversing its AppDir working tree', () => {
    const { root } = fixture()
    const bundleDir = join(root, 'linux-x86_64')
    const appDir = join(bundleDir, 'appimage', 'dmosh.AppDir')
    mkdirSync(appDir, { recursive: true })
    writeFileSync(join(appDir, 'dmosh.png'), 'working tree icon')
    symlinkSync('dmosh.png', join(appDir, '.DirIcon'), 'file')
    writeFileSync(join(appDir, 'not-a-release.AppImage'), 'intermediate file')
    const output = join(root, 'linux-stage')

    const metadata = stageRelease({ root, tag, commit, platform: 'linux-x86_64', bundleDir, output })

    expect(metadata.artifacts.map(({ name }) => name).sort()).toEqual(['dmosh.AppImage', 'dmosh.AppImage.sig'])
    expect(readFileSync(join(output, 'dmosh.AppImage'), 'utf8')).toBe('linux-x86_64 updater bytes')
  })
  it('still rejects an installer symlink outside the AppDir working tree', () => {
    const { root } = fixture()
    const bundleDir = join(root, 'linux-x86_64')
    const installer = join(bundleDir, 'dmosh.AppImage')
    writeFileSync(join(root, 'outside.AppImage'), 'outside installer')
    rmSync(installer)
    symlinkSync('../outside.AppImage', installer, 'file')

    expect(() => stageRelease({ root, tag, commit, platform: 'linux-x86_64', bundleDir, output: join(root, 'symlink-stage') })).toThrow('Unexpected symlink in release bundles')
  })
})

describe('complete release manifest', () => {
  it('refuses stale or duplicate draft assets and incomplete promotion', () => {
    const expected = [{ name: 'bundle.exe' }, { name: 'latest.json' }]
    expect(() => assertRemoteAssetNames([{ name: 'old-bundle.exe' }], expected, { allowMissing: true })).toThrow('Unexpected')
    expect(() => assertRemoteAssetNames([{ name: 'bundle.exe' }, { name: 'bundle.exe' }], expected)).toThrow('duplicate')
    expect(() => assertRemoteAssetNames([{ name: 'bundle.exe' }], expected)).toThrow('missing required')
    expect(() => assertRemoteAssetNames([{ name: 'bundle.exe' }], expected, { allowMissing: true })).not.toThrow()
    expect(() => assertRemoteAssetNames(expected, expected)).not.toThrow()
  })
  it('uses immutable URLs and both legacy and bundle-specific platform keys', () => {
    const { options } = fixture()
    const { assets, manifest } = validateStagedRelease(options)
    expect(assets).toHaveLength(9)
    expect(Object.keys(manifest.platforms)).toHaveLength(6)
    for (const platform of Object.keys(RELEASE_PLATFORMS)) {
      expect(manifest.platforms[platform].url).toContain(`/releases/download/${tag}/`)
      expect(manifest.platforms[platform].signature).toBe(signature)
    }
    expect(manifest.platforms['windows-x86_64-nsis']).toEqual(manifest.platforms['windows-x86_64'])
  })
  it('refuses missing platform metadata', () => {
    const { output, options } = fixture()
    rmSync(join(output, 'release-linux-x86_64.json'))
    expect(() => validateStagedRelease(options)).toThrow()
  })
  it('detects a modified bundle even when its size is unchanged', () => {
    const { output, options } = fixture()
    const name = 'dmosh.AppImage'
    const bytes = readFileSync(join(output, name))
    bytes[0] ^= 1
    writeFileSync(join(output, name), bytes)
    expect(() => validateStagedRelease(options)).toThrow('integrity mismatch')
  })
  it('refuses a stale ordinary installer alongside the current updater bundle', () => {
    const { root } = fixture()
    const bundleDir = join(root, 'darwin-aarch64')
    writeFileSync(join(bundleDir, 'dmosh_0.2.1_aarch64.dmg'), 'stale cached installer')
    expect(() => stageRelease({ root, tag, commit, platform: 'darwin-aarch64', bundleDir, output: join(root, 'stale-stage') })).toThrow('Installer filename version mismatch')
  })
  it('accepts a current versioned installer alongside an unversioned macOS updater', () => {
    const { root } = fixture()
    const bundleDir = join(root, 'darwin-aarch64')
    writeFileSync(join(bundleDir, 'dmosh_0.2.2_aarch64.dmg'), 'current installer')
    expect(() => stageRelease({ root, tag, commit, platform: 'darwin-aarch64', bundleDir, output: join(root, 'current-stage') })).not.toThrow()
  })
  it('rejects metadata from another build commit', () => {
    const { output, options } = fixture()
    changeMetadata(output, 'darwin-aarch64', (metadata) => { metadata.commit = 'b'.repeat(40) })
    expect(() => validateStagedRelease(options)).toThrow('metadata mismatch')
  })
  it('rejects path traversal and unrecognized files', () => {
    const { output, options } = fixture()
    changeMetadata(output, 'linux-x86_64', (metadata) => { metadata.artifacts[0].name = '../outside' })
    expect(() => validateStagedRelease(options)).toThrow('Unsafe')
    const clean = fixture()
    writeFileSync(join(clean.output, 'unexpected.exe'), 'extra')
    expect(() => validateStagedRelease(clean.options)).toThrow('Unexpected')
  })
  it('refuses a manifest that advertises an unsigned updater', () => {
    const { output, options } = fixture()
    changeMetadata(output, 'windows-x86_64', (metadata) => { metadata.artifacts = metadata.artifacts.filter(({ name }) => !name.endsWith('.sig')) })
    expect(() => validateStagedRelease(options)).toThrow('Missing updater')
  })
  it('does not mistake a partial build for an all-platform release', () => {
    const { options } = fixture()
    expect(() => validateStagedRelease({ ...options, platforms: ['darwin-aarch64'] })).toThrow('Unexpected staged')
  })
  it('rejects a configuration that would strand activation', () => {
    const { root } = fixture()
    const path = join(root, 'src-tauri/tauri.conf.json')
    const config = JSON.parse(readFileSync(path, 'utf8'))
    config.identifier = 'changed.identifier'
    writeFileSync(path, JSON.stringify(config))
    expect(() => stageRelease({ root, tag, commit, platform: 'linux-x86_64', bundleDir: join(root, 'linux-x86_64'), output: join(root, 'new') })).toThrow('identifier')
  })
  it('maps MSI clients to the signed MSI installer while retaining the NSIS fallback', () => {
    const { root, output, options } = fixture()
    const bundleDir = join(root, 'windows-x86_64')
    writeFileSync(join(bundleDir, 'dmosh.msi'), 'windows msi updater')
    writeFileSync(join(bundleDir, 'dmosh.msi.sig'), signature)
    stageRelease({ root, tag, commit, platform: 'windows-x86_64', bundleDir, output })
    const { manifest } = validateStagedRelease(options)
    expect(manifest.platforms['windows-x86_64-msi'].url).toMatch(/dmosh\.msi$/)
    expect(manifest.platforms['windows-x86_64'].url).toMatch(/-setup\.exe$/)
  })
})
