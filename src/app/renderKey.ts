import type { MoshOptions } from '../mosh/datamosh'
import type { EffectMask } from '../mosh/selection'

const identities = new WeakMap<File | EffectMask, number>()
let nextId = 0

function identity(value: File | EffectMask) {
  let id = identities.get(value)
  if (id === undefined) {
    id = ++nextId
    identities.set(value, id)
  }
  return id
}

/** A session-local key. Mask edits replace the immutable geometry, so even a
 * tracked mask can be matched without serializing its per-frame pixels. */
export function renderKey(inputs: File[], options: MoshOptions) {
  const mask = options.mask
  return JSON.stringify({
    inputs: inputs.map(identity),
    ...options,
    mask: mask ? { identity: identity(mask), invert: Boolean(mask.invert) } : undefined,
  })
}
