import type { AviChunk } from './avi'

/** Parsed AVI streams that do not depend on the chosen effect. Every
 * single-clip effect starts from the same transcode of the same prepared
 * section, so a new effect only repeats the frame surgery and encode. */
export interface ParsedStream { head: Uint8Array; chunks: AviChunk[] }

const MAX_ENTRIES = 4
const MAX_BYTES = 96 * 1024 * 1024
const identities = new WeakMap<Blob, number>()
let nextIdentity = 0
const entries = new Map<string, ParsedStream>()

const size = (stream: ParsedStream) => stream.head.byteLength + stream.chunks.reduce((sum, chunk) => sum + chunk.data.byteLength, 0)

function identity(source: Blob): number {
  let id = identities.get(source)
  if (id === undefined) { id = ++nextIdentity; identities.set(source, id) }
  return id
}

export function transcodeKey(source: Blob, ...parts: unknown[]): string {
  return JSON.stringify([identity(source), ...parts])
}

/** A fresh array of the same immutable chunks: callers may reorder the array,
 * and frame provenance continues to follow chunk identity. */
export function cachedTranscode(key: string): ParsedStream | undefined {
  const hit = entries.get(key)
  if (!hit) return undefined
  entries.delete(key)
  entries.set(key, hit)
  return { head: hit.head, chunks: hit.chunks.slice() }
}

export function storeTranscode(key: string, stream: ParsedStream): void {
  const bytes = size(stream)
  if (bytes > MAX_BYTES) return
  entries.set(key, { head: stream.head, chunks: stream.chunks.slice() })
  let total = [...entries.values()].reduce((sum, entry) => sum + size(entry), 0)
  while (entries.size > MAX_ENTRIES || total > MAX_BYTES) {
    const [oldest, entry] = entries.entries().next().value as [string, ParsedStream]
    total -= size(entry)
    entries.delete(oldest)
  }
}

export function clearTranscodes(): void { entries.clear() }
