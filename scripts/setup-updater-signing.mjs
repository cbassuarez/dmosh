// One-time updater signing setup. Never prints private material or overwrites
// an existing trust root. The encrypted backup stays gitignored and mode 0600.
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyUpdaterSignature } from './updater-signature.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repo = 'cbassuarez/dmosh'
const backup = resolve(root, '.release-secrets/updater')
const keyPath = resolve(backup, 'dmosh.key')
const passwordPath = resolve(backup, 'password')
const configPath = resolve(root, 'src-tauri/tauri.conf.json')
const cliPath = resolve(root, 'node_modules/@tauri-apps/cli/tauri.js')

function run(command, args, input, env = process.env) {
  const result = spawnSync(command, args, { cwd: root, input, env, encoding: 'utf8', stdio: 'pipe', timeout: 120_000 })
  // Some signer commands echo the private key. Do not forward child output.
  if (result.error || result.status !== 0) throw new Error(`${command} failed (exit ${result.status ?? 'unavailable'}). Private output suppressed.`)
  return result.stdout
}

try {
  run('git', ['check-ignore', '--quiet', '.release-secrets/updater/dmosh.key'])
  const config = JSON.parse(readFileSync(configPath, 'utf8'))
  const names = JSON.parse(run('gh', ['secret', 'list', '--repo', repo, '--json', 'name'])).map(({ name }) => name)
  const hasRemoteKey = names.includes('TAURI_SIGNING_PRIVATE_KEY')
  const hasLocalKey = existsSync(keyPath)
  if (hasRemoteKey && !hasLocalKey) {
    throw new Error('An updater key already exists in GitHub. Recover its backup instead of generating a replacement.')
  }
  if (!hasLocalKey && config.plugins?.updater?.pubkey) {
    throw new Error('This app already trusts an updater key. Recover its backup instead of replacing it.')
  }
  mkdirSync(backup, { recursive: true, mode: 0o700 })
  chmodSync(resolve(root, '.release-secrets'), 0o700)
  chmodSync(backup, 0o700)
  if (!existsSync(passwordPath)) {
    if (hasLocalKey) throw new Error('The backup password is missing. Recover it before continuing.')
    writeFileSync(passwordPath, randomBytes(48).toString('base64url'), { flag: 'wx', mode: 0o600 })
  }
  const password = readFileSync(passwordPath, 'utf8')
  if (!hasLocalKey) {
    // Tauri accepts the password as an argument; spawn directly, never a shell.
    run(process.execPath, [cliPath, 'signer', 'generate', '--ci', '--password', password, '--write-keys', keyPath])
  }
  chmodSync(keyPath, 0o600)
  chmodSync(`${keyPath}.pub`, 0o600)
  chmodSync(passwordPath, 0o600)
  const pubkey = readFileSync(`${keyPath}.pub`, 'utf8').trim()
  if (config.plugins?.updater?.pubkey && config.plugins.updater.pubkey !== pubkey) {
    throw new Error('The backup key does not match the app trust root. No GitHub secrets were changed.')
  }
  const probePath = resolve(backup, 'signing-probe')
  const probe = randomBytes(128)
  try {
    writeFileSync(probePath, probe, { flag: 'wx', mode: 0o600 })
    run(process.execPath, [cliPath, 'signer', 'sign', probePath], undefined, {
      ...process.env,
      TAURI_SIGNING_PRIVATE_KEY: readFileSync(keyPath, 'utf8'),
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password,
    })
    verifyUpdaterSignature(pubkey, readFileSync(`${probePath}.sig`, 'utf8'), probe)
  } finally {
    rmSync(probePath, { force: true })
    rmSync(`${probePath}.sig`, { force: true })
  }
  run('gh', ['secret', 'set', 'TAURI_SIGNING_PRIVATE_KEY', '--repo', repo], readFileSync(keyPath))
  run('gh', ['secret', 'set', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD', '--repo', repo], password)
  config.plugins ??= {}
  config.plugins.updater ??= {}
  config.plugins.updater.pubkey = pubkey
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`)
  console.log('Configured both GitHub updater signing secrets and the app public key.')
  console.log('Protected local backup: .release-secrets/updater/ (copy to your secure backup store).')
} catch (error) {
  console.error(`[updater-signing] ${error.message}`)
  process.exitCode = 1
}
