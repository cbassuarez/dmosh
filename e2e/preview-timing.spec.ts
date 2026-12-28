import { expect, test, type Page } from '@playwright/test'
import { fileURLToPath } from 'node:url'

// The fixture is 90 frames at 30 fps: one I-frame and 89 P-frames. The
// expected lengths follow the effect definitions, not the app's own output:
//   bloom at 2× adds one copy per P-frame:                 90 + 89 = 179
//   stutter (every 12th P-frame, 4 extra copies):         90 + 8·4 = 122
//   bloomBurst (16 repeats of one frame):                  90 + 16 = 106
//   shuffle / reverse / sort reorder without adding:              90
const FIXTURE = fileURLToPath(new URL('./fixtures/testsrc-3s.mp4', import.meta.url))
const FPS = 30
const FRAMES = { bloom: 179, stutter: 122, bloomBurst: 106, shuffle: 90, reverse: 90, sort: 90 } as const
type Effect = keyof typeof FRAMES
const EFFECTS = Object.keys(FRAMES) as Effect[]
const BLANK = '–:––.–– / –:––.––'

interface Snapshot {
  effect: string | undefined
  busy: boolean
  clock: string
  length: number | null
  videos: { label: string; duration: number; time: number; paused: boolean; rate: number }[]
}

const seconds = (text: string) => {
  const match = /(\d+):(\d+\.\d+)$/.exec(text.trim())
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

async function snapshot(page: Page): Promise<Snapshot> {
  const raw = await page.evaluate(() => {
    const stage = document.querySelector<HTMLElement>('.preview-comparison-stage')
    const layer = stage?.querySelector('[data-preview-pair]:not([aria-hidden])')
    return {
      effect: document.querySelector<HTMLElement>('[data-effect-demo][aria-pressed="true"]')?.dataset.effectDemo,
      busy: stage?.dataset.busy === 'true',
      clock: stage?.querySelector<HTMLElement>('.preview-transport-clock')?.dataset.time ?? '',
      videos: [...(layer?.querySelectorAll('video') ?? [])]
        .filter(video => getComputedStyle(video).display !== 'none')
        .map(video => ({
          label: video.getAttribute('aria-label') ?? '', duration: video.duration,
          time: video.currentTime, paused: video.paused, rate: video.playbackRate,
        })),
    }
  })
  return { ...raw, length: seconds(raw.clock.split(' / ')[1] ?? '') }
}

/** Sample count of the visible preview MP4, read from its `stsz` box. */
async function previewFrames(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const video = document.querySelector<HTMLVideoElement>('[data-preview-pair]:not([aria-hidden]) video[aria-label="Preview video"]')
    if (!video) return -1
    const bytes = new Uint8Array(await (await fetch(video.src)).arrayBuffer())
    for (let i = 4; i + 16 < bytes.length; i++) {
      if (bytes[i] === 0x73 && bytes[i + 1] === 0x74 && bytes[i + 2] === 0x73 && bytes[i + 3] === 0x7a) {
        const view = new DataView(bytes.buffer, i + 4)
        return view.getUint32(8)
      }
    }
    return -1
  })
}

async function open(page: Page) {
  await page.goto('/')
  const start = page.locator('dialog[open]')
  if (await start.count()) await start.locator('button').last().click()
  await page.locator('input[type=file]').first().setInputFiles(FIXTURE)
}

/** Wait for the selected effect's own preview, observing every state on the way. */
async function settle(page: Page, effect: Effect, violations: string[], timeout = 60_000) {
  const expected = FRAMES[effect] / FPS
  const deadline = Date.now() + timeout
  for (;;) {
    const state = await snapshot(page)
    // Rule 1/2: any length on screen belongs to the selected recipe; while
    // the result of an earlier choice is shown, nothing may claim a length.
    if (state.length !== null && state.length > 0 && Math.abs(state.length - expected) > 0.02) {
      violations.push(`${effect}: clock shows ${state.clock}, expected ${expected.toFixed(2)} s or a blank clock (${JSON.stringify(state)})`)
    }
    if (state.clock === BLANK && state.videos.some(video => !video.paused)) {
      violations.push(`${effect}: media kept playing while its replacement rendered`)
    }
    const preview = state.videos.find(video => video.label === 'Preview video')
    if (!state.busy && state.clock !== BLANK && preview && Math.abs(preview.duration - expected) < 0.02) {
      for (const video of state.videos) {
        if (Math.abs(video.duration - preview.duration) > 0.02) violations.push(`${effect}: ${video.label} lasts ${video.duration}, preview ${preview.duration}`)
      }
      return state
    }
    if (Date.now() > deadline) throw new Error(`${effect} never settled: ${JSON.stringify(state)}`)
    await page.waitForTimeout(25)
  }
}

test('every effect switch shows only the selected effect\'s length, and holds the old one dimmed', async ({ page }) => {
  await open(page)
  const violations: string[] = []
  await settle(page, 'bloom', violations)
  for (const effect of ['shuffle', 'bloom', 'stutter', 'reverse', 'bloomBurst', 'bloom'] as const) {
    await page.locator(`button[data-effect-demo=${effect}]`).click()
    await settle(page, effect, violations)
    expect(await previewFrames(page)).toBe(FRAMES[effect])
  }
  expect(violations).toEqual([])
})

test('an edit during the first comparison encode reuses the source frames on a fresh worker', async ({ page }) => {
  // Interrupt after both AVIs are cached, before the first pair is playable.
  // The replacement worker must handle a timed MP4 as its very first command.
  await page.addInitScript(() => {
    let switched = false
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(send, worker, args) {
        const result = Reflect.apply(send, worker, args)
        const [message] = args
        if (!switched && message?.type === 'EXEC' && message.data?.args?.at(-1) === 'clean-reference.mp4') {
          switched = true
          queueMicrotask(() => document.querySelector<HTMLButtonElement>('button[data-effect-demo=shuffle]')?.click())
        }
        return result
      },
    })
  })
  await open(page)
  await expect(page.locator('button[data-effect-demo=shuffle]')).toHaveAttribute('aria-pressed', 'true', { timeout: 60_000 })
  const violations: string[] = []
  const state = await settle(page, 'shuffle', violations)
  expect(state.videos).toHaveLength(2)
  expect(await previewFrames(page)).toBe(FRAMES.shuffle)
  expect(violations).toEqual([])
})

test('the Original and the preview play in lockstep at normal speed', async ({ page }) => {
  await open(page)
  await settle(page, 'bloom', [])
  const play = page.getByRole('button', { name: 'Play preview' })
  if (await play.count()) await play.click()
  const first = await snapshot(page)
  const started = Date.now()
  let worstDrift = 0
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(50)
    const state = await snapshot(page)
    const [original, preview] = ['Original preview', 'Preview video'].map(label => state.videos.find(video => video.label === label)!)
    worstDrift = Math.max(worstDrift, Math.abs(original.time - preview.time))
    expect(original.rate).toBe(1)
    expect(preview.rate).toBe(1)
  }
  const last = await snapshot(page)
  const elapsed = (Date.now() - started) / 1000
  const advanced = last.videos[1].time - first.videos[1].time
  // The clip is nearly 6 s, so a 1.5 s window never wraps.
  expect(advanced / elapsed).toBeGreaterThan(0.8)
  expect(advanced / elapsed).toBeLessThan(1.2)
  expect(worstDrift).toBeLessThan(0.1)
})

test('the clock shows the actual duration without extra playback notes', async ({ page }) => {
  await open(page)
  expect((await settle(page, 'bloom', [])).length).toBeCloseTo(FRAMES.bloom / FPS, 2)
  await expect(page.getByRole('note')).toHaveCount(0)
  await page.locator('button[data-effect-demo=shuffle]').click()
  expect((await settle(page, 'shuffle', [])).length).toBeCloseTo(FRAMES.shuffle / FPS, 2)
  await expect(page.getByRole('note')).toHaveCount(0)
})

test('20 randomized effect-switch sequences settle on an identical result', async ({ page }) => {
  await open(page)
  const violations: string[] = []
  await settle(page, 'bloom', violations)
  let seed = 0x6d6f7368
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  const outcomes = new Set<string>()
  for (let run = 0; run < Number(process.env.DMOSH_E2E_RUNS ?? 20); run++) {
    const clicks = 2 + Math.floor(random() * 4)
    for (let i = 0; i < clicks; i++) {
      const effect = EFFECTS[Math.floor(random() * EFFECTS.length)]
      await page.locator(`button[data-effect-demo=${effect}]`).click()
      await page.waitForTimeout(Math.floor(random() * 400))
    }
    if ((await snapshot(page)).effect === 'bloom') {
      await page.locator('button[data-effect-demo=shuffle]').click()
      await page.waitForTimeout(Math.floor(random() * 400))
    }
    await page.locator('button[data-effect-demo=bloom]').click()
    const state = await settle(page, 'bloom', violations)
    outcomes.add(`${state.clock.split(' / ')[1]} · ${await previewFrames(page)} frames`)
  }
  expect([...outcomes]).toEqual(['0:05.97 · 179 frames'])
  expect(violations).toEqual([])
})
