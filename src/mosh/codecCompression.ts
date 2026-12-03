/** MPEG-4 quantizer scale. Higher values discard more residual detail. */
export function normalizeCodecCompression(value: number): number {
  if (!Number.isFinite(value)) return 8
  return Math.max(4, Math.min(9, Math.round(value)))
}

/** Resolve old recipes too: an absent field retains amount-linked encoding. */
export function resolveCodecCompression(intensity: number, compression?: number): number {
  if (compression !== undefined) return normalizeCodecCompression(compression)
  return 4 + Math.round(Math.max(0, Math.min(1, intensity)) * 5)
}
