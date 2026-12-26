import { expect, test } from '@playwright/test'

test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin
  await page.route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
})

test.describe('phone empty state', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('Pocket animates, responds to a tap and stays on screen after rotation', async ({ page }, info) => {
    await page.addInitScript(() => localStorage.setItem('dmosh.sprite.battery', '1'))
    await page.goto('/')
    const canvas = page.locator('.dmosh-sprite[data-rig="phone"] canvas')
    await expect(canvas).toBeInViewport()
    await expect(canvas).toHaveCSS('width', '84px')
    const frame = () => canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL())
    const first = await frame()
    await expect.poll(async () => (await frame()) !== first).toBe(true)
    await page.screenshot({ path: info.outputPath('phone.png') })
    await canvas.tap()
    await expect(page.getByText('no clip loaded')).toBeVisible()
    await page.setViewportSize({ width: 844, height: 390 })
    await expect(canvas).toBeInViewport()
  })

  test('reduced motion paints a still handset', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/')
    const canvas = page.locator('.dmosh-sprite[data-rig="phone"] canvas')
    await expect(canvas).toBeVisible()
    const frame = () => canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL())
    const first = await frame()
    expect(first.length).toBeGreaterThan(2000)
    await page.waitForTimeout(450)
    expect(await frame()).toEqual(first)
  })
})

test('a narrow desktop window keeps the laptop or monitor', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.locator('.dmosh-sprite')).toHaveAttribute('data-rig', /^(lid|flatline)$/)
})
