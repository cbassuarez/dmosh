import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import sharp from 'sharp'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (path) => readFileSync(`${root}${path}`)
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')

describe('production flower Dock artwork', () => {
  it('tracks the transparent logo, source motion and packaged icon provenance', async () => {
    const manifest = JSON.parse(read('assets/brand/dock-motion.json'))
    expect(manifest.durationSeconds).toBe(3.5)
    expect(manifest.prediction.source_colors_used).toBe(false)
    expect(manifest.bankSHA256).toBe(hash(read('assets/brand/dock-motion.bin')))
    expect(manifest.stillSHA256).toBe(hash(read('assets/brand/dock-still.png')))
    expect(manifest.bundleIconSHA256).toBe(hash(read(manifest.bundleIcon)))
    const config = JSON.parse(read('src-tauri/tauri.conf.json'))
    expect(`src-tauri/${config.bundle.icon.find((path) => path.endsWith('.icns'))}`).toBe(manifest.bundleIcon)
    expect(manifest.source.sha256).toBe(hash(read(manifest.source.file)))
    expect(manifest.artwork.sha256).toBe(hash(read(manifest.artwork.file)))
    expect(manifest.artwork.originalSHA256).toBe(hash(read(manifest.artwork.original)))
    expect(manifest.prediction.generatorSHA256).toBe(hash(read('scripts/make-logo-datamosh.py')))
    const expected = await sharp(read(manifest.artwork.file)).resize(256, 256).ensureAlpha().raw().toBuffer()
    expect((await sharp(read('assets/brand/dock-still.png')).ensureAlpha().raw().toBuffer()).equals(expected)).toBe(true)
  })

  it('corrupts the logo and its alpha, then refreshes the exact same resting artwork', async () => {
    const bank = read('assets/brand/dock-motion.bin')
    const still = read('assets/brand/dock-still.png')
    expect(bank.subarray(0, 8).toString()).toBe('DMOSHDK1')
    expect(bank.readUInt32LE(8)).toBe(84)
    expect(bank.readUInt32LE(12)).toBe(24)
    const resting = await sharp(still).ensureAlpha().raw().toBuffer()
    const alpha = (data) => Buffer.from(data.filter((_, offset) => offset % 4 === 3))
    const restingAlpha = alpha(resting)
    const opaque = (values) => values.reduce((sum, value) => sum + (value > 250 ? 1 : 0), 0)
    let cursor = 16, changed = 0, movedAlpha = 0, damage
    for (let index = 0; index < 84; index++) {
      const length = bank.readUInt32LE(cursor)
      cursor += 4
      const png = bank.subarray(cursor, cursor + length)
      cursor += length
      const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
      expect([info.width, info.height, info.channels]).toEqual([256, 256, 4])
      const frameAlpha = alpha(data)
      // A true freeform icon: no tile in the native frames, even during damage.
      for (const pixel of [0, 255, 256 * 255, 256 * 256 - 1]) expect(frameAlpha[pixel]).toBe(0)
      expect(frameAlpha.filter((value) => value === 0).length / frameAlpha.length).toBeGreaterThan(0.6)
      expect(opaque(frameAlpha)).toBeGreaterThan(opaque(restingAlpha) * 0.3)
      if (!data.equals(resting)) changed++
      if (!frameAlpha.equals(restingAlpha)) movedAlpha++
      if (index < 10 || index >= 75) expect(png.equals(still)).toBe(true)
      if (index === 69) damage = data
      if (index >= 70 && index < 75) expect(data.equals(damage)).toBe(true)
    }
    expect(cursor).toBe(bank.length)
    expect(changed).toBeGreaterThan(45)
    expect(movedAlpha).toBeGreaterThan(45)
  })
})
