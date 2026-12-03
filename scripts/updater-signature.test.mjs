import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { verifyUpdaterSignature } from './updater-signature.mjs'

function fixture(algorithm = 'ED') {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const keyId = randomBytes(8)
  const rawKey = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)
  const bytes = Buffer.from('dmosh update verification probe')
  const key = Buffer.from(`untrusted comment: public key\n${Buffer.concat([Buffer.from('Ed'), keyId, rawKey]).toString('base64')}\n`).toString('base64')
  const rawSig = sign(null, algorithm === 'ED' ? createHash('blake2b512').update(bytes).digest() : bytes, privateKey)
  const comment = 'timestamp:1796250000\tfile:probe'
  const sig = Buffer.from(`untrusted comment: signature\n${Buffer.concat([Buffer.from(algorithm), keyId, rawSig]).toString('base64')}\ntrusted comment: ${comment}\n${sign(null, Buffer.concat([rawSig, Buffer.from(comment)]), privateKey).toString('base64')}\n`).toString('base64')
  return { key, sig, bytes }
}

describe('updater signing key probe', () => {
  it.each(['ED', 'Ed'])('verifies %s minisign envelopes', (algorithm) => {
    const { key, sig, bytes } = fixture(algorithm)
    expect(() => verifyUpdaterSignature(key, sig, bytes)).not.toThrow()
  })
  it('rejects changed payload bytes', () => {
    const { key, sig } = fixture()
    expect(() => verifyUpdaterSignature(key, sig, Buffer.from('changed'))).toThrow('verification failed')
  })
  it('rejects a replacement private key', () => {
    const { key, bytes } = fixture()
    expect(() => verifyUpdaterSignature(key, fixture().sig, bytes)).toThrow('does not match')
  })
  it('rejects a forged trusted comment', () => {
    const { key, sig, bytes } = fixture()
    const forged = Buffer.from(Buffer.from(sig, 'base64').toString().replace('timestamp:1796250000', 'timestamp:1796250001')).toString('base64')
    expect(() => verifyUpdaterSignature(key, forged, bytes)).toThrow('verification failed')
  })
})
