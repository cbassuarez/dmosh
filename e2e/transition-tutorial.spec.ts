import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const tutorial = '/datamosh-transition/'
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

async function allowSiteOnly(page: Page, baseURL: string) {
  const origin = new URL(baseURL).origin
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue()
    return route.abort()
  })
}

test.beforeEach(async ({ page, baseURL }) => {
  await allowSiteOnly(page, baseURL!)
})

test('the watch page works without JavaScript and matches its video metadata', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, javaScriptEnabled: false })
  await allowSiteOnly(page, baseURL!)
  await page.goto(tutorial)
  const video = page.locator('#result')
  await expect(video).toHaveAttribute('controls', '')
  const meta = JSON.parse(await page.locator('script[type="application/ld+json"]').innerText())
  expect(meta['@type']).toBe('VideoObject')
  expect(meta.uploadDate).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/)
  expect(new URL(meta.contentUrl).pathname).toBe(tutorial + 'transition.mp4')
  expect(new URL(meta.thumbnailUrl).pathname).toBe(tutorial + 'poster.jpg')
  await expect(page.locator('.purchase-cta')).toHaveAttribute('href', '/?example=transition')
  await expect(page.locator('a[download]')).toHaveCount(4)
  const sitemap = await page.request.get('/sitemap.xml')
  expect(sitemap.ok()).toBe(true)
  const xml = await sitemap.text()
  expect(xml).toContain(`<video:publication_date>${meta.uploadDate}</video:publication_date>`)
  expect(xml).toContain(`<video:content_loc>${meta.contentUrl}</video:content_loc>`)
  expect(xml).toContain(`<video:thumbnail_loc>${meta.thumbnailUrl}</video:thumbnail_loc>`)
  await page.close()
})

test('paused scrubbing, captions, frame-matched comparison and replay', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(tutorial)
  const frame = page.getByRole('slider', { name: 'Video frame' })
  const video = page.locator('#result')
  await expect(frame).toBeVisible()
  await expect(video).toHaveJSProperty('paused', true)
  await expect(video).toHaveJSProperty('duration', 5)
  await page.getByRole('button', { name: 'Pause at 3 seconds' }).click()
  await expect(frame).toHaveValue('72')
  await frame.fill('75')
  await expect(frame).toHaveValue('75')
  await page.getByRole('button', { name: 'Captions' }).click()
  await expect(page.locator('#captions')).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Clean cut' }).click()
  await expect(page.locator('#reference')).toHaveJSProperty('duration', 5)
  await expect(page.locator('#reference')).toHaveJSProperty('paused', true)
  await expect(frame).toHaveValue('75')
  await frame.press('ArrowRight')
  await page.getByRole('button', { name: 'Datamosh', exact: true }).click()
  await expect(frame).toHaveValue('76')
  await expect(video).toBeVisible()
  await page.locator('#captions').click()
  await page.screenshot({ path: info.outputPath('watch.png'), fullPage: true })
  await page.getByRole('button', { name: 'Replay cut' }).click()
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(1.6)
  await page.getByRole('button', { name: 'Clean cut' }).click()
  await expect(page.locator('#reference')).toHaveJSProperty('paused', false)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect(page.locator('#reference')).toHaveJSProperty('paused', true)
})

test('small phone links, on-demand help and a failed clip retry', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Two-clip transition' })).toBeVisible()
  await page.getByRole('button', { name: 'Getting started', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByRole('button', { name: 'Close getting started' }).click()
  await page.getByRole('link', { name: 'How to datamosh' }).click()
  await page.locator('a[href="/datamosh-transition/"]').click()
  await expect(page.locator('#frame')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.route('**/clip-b.mp4', route => route.fulfill({ status: 404 }))
  await page.getByRole('link', { name: 'Try this transition' }).click()
  await expect(page.getByRole('alert')).toHaveText('Couldn’t load the transition clips.')
  await page.unroute('**/clip-b.mp4')
  await page.getByRole('button', { name: 'Retry example' }).click()
  await expect(page.getByText('Flowers → Spiral')).toBeVisible()
})

for (const width of [390, 1280]) {
  test('editor to tutorial to real transition download at width ' + width, async ({ page }, info) => {
    const mobile = width < 768
    await page.setViewportSize({ width, height: mobile ? 844 : 800 })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto('/')
    if (!mobile) await page.getByRole('button', { name: 'Close getting started' }).click()
    if (mobile) {
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(page.getByRole('link', { name: 'desktop app' })).toBeVisible()
      await expect(page.getByRole('link', { name: 'How to datamosh' })).toBeVisible()
      await page.screenshot({ path: info.outputPath('phone.png') })
    }
    await page.locator('a[href="/datamosh-transition/"]').click()
    await expect(page.locator('#frame')).toBeVisible()
    await page.locator('#frame').fill('75')
    await expect(page.locator('#result')).toHaveJSProperty('seeking', false)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    await page.screenshot({ path: info.outputPath('tutorial.png'), fullPage: true })
    await page.getByRole('link', { name: 'Try this transition' }).click()
    await expect(page.getByRole('slider', { name: 'Removal window' })).toHaveValue('70')
    if (mobile) {
      await expect(page.getByText('Flowers → Spiral')).toBeVisible()
      await expect(page.getByRole('button', { name: /Codec compression/ })).toBeInViewport()
    }
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const preview = page.locator('[data-preview-pair]:not([aria-hidden]) .preview-comparison-result')
    await expect(preview).toHaveJSProperty('duration', 5, { timeout: 60000 })
    await page.screenshot({ path: info.outputPath('editor.png') })
    const download = page.waitForEvent('download', { timeout: 90000 })
    await page.getByRole('button', { name: mobile ? 'Download MP4' : 'Download', exact: true }).click()
    const file = await download
    const bytes = await readFile(await file.path())
    expect(sha(bytes)).toBe(sha(await readFile('public/datamosh-transition/transition.mp4')))
    expect(errors).toEqual([])
  })
}
