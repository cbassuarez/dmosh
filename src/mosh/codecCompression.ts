import type { MoshEffect } from './datamosh'

export const CODEC_COMPRESSION = { min: 4, max: 9, default: 8 } as const

/** MPEG-4 quantizer scale. Higher values discard more residual detail. */
export function normalizeCodecCompression(value: number): number {
  if (!Number.isFinite(value)) return CODEC_COMPRESSION.default
  return Math.max(CODEC_COMPRESSION.min, Math.min(CODEC_COMPRESSION.max, Math.round(value)))
}

/** Resolve old recipes too: an absent field retains amount-linked encoding. */
export function resolveCodecCompression(intensity: number, compression?: number): number {
  if (compression !== undefined) return normalizeCodecCompression(compression)
  return CODEC_COMPRESSION.min + Math.round(Math.max(0, Math.min(1, intensity)) * (CODEC_COMPRESSION.max - CODEC_COMPRESSION.min))
}

export function usesCodecCompression(effect: MoshEffect): boolean {
  return effect !== 'flow' && effect !== 'motionExtraction'
}
