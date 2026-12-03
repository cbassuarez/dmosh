import { createHash, createPublicKey, verify } from 'node:crypto'

// Verify Tauri's base64-wrapped minisign envelope before provisioning a
// recovered signing key. The production updater uses its own native verifier.
export function verifyUpdaterSignature(publicKey, signature, bytes) {
  const publicLines = Buffer.from(publicKey.trim(), 'base64').toString('utf8').trim().split(/\r?\n/)
  const signatureLines = Buffer.from(signature.trim(), 'base64').toString('utf8').trim().split(/\r?\n/)
  if (publicLines.length !== 2 || signatureLines.length !== 4 || !signatureLines[2].startsWith('trusted comment: ')) throw new Error('Invalid updater signing envelope')
  const key = Buffer.from(publicLines[1], 'base64')
  const sig = Buffer.from(signatureLines[1], 'base64')
  const global = Buffer.from(signatureLines[3], 'base64')
  if (key.length !== 42 || key.subarray(0, 2).toString() !== 'Ed' || sig.length !== 74 || global.length !== 64 || !key.subarray(2, 10).equals(sig.subarray(2, 10))) throw new Error('Updater signing key does not match the signature')
  const algorithm = sig.subarray(0, 2).toString()
  if (algorithm !== 'Ed' && algorithm !== 'ED') throw new Error('Unsupported updater signing algorithm')
  const verifyingKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key.subarray(10)]), format: 'der', type: 'spki' })
  const content = algorithm === 'ED' ? createHash('blake2b512').update(bytes).digest() : bytes
  const trustedComment = Buffer.from(signatureLines[2].slice('trusted comment: '.length))
  if (!verify(null, content, verifyingKey, sig.subarray(10)) || !verify(null, Buffer.concat([sig.subarray(10), trustedComment]), verifyingKey, global)) throw new Error('Updater signature verification failed')
}
