/** Session-owned matched clean reference, never uploaded or persisted. */
const references = new WeakMap<Blob, Blob>()
const notes = new WeakMap<Blob, string>()
export function attachRenderReference(result: Blob, reference: Blob): Blob { references.set(result, reference); return result }
export function getRenderReference(result: Blob): Blob | undefined { return references.get(result) }
export function attachComparisonNote(result: Blob, note: string): Blob { notes.set(result, note); return result }
export function getComparisonNote(result: Blob): string | undefined { return notes.get(result) }
