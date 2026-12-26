import { expect, test, type Page } from '@playwright/test'

// Do not inherit the editor suite's relaxed autoplay policy.
test.use({ launchOptions: { args: [], executablePath: process.env.DMOSH_E2E_CHROME || undefined } })
test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin
  await page.route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
})

async function expectMotion(page: Page) {
  const video = page.locator('[data-comparison-active]')
  await expect(video).toHaveJSProperty('muted', true)
  await expect(video).toHaveJSProperty('playsInline', true)
  const time = () => video.evaluate((element: HTMLVideoElement) => element.currentTime)
  const initial = await time()
  await expect.poll(time).not.toBe(initial)
  const readFrame = () => page.locator('[data-comparison-canvas]').evaluate((canvas: HTMLCanvasElement) =>
    Array.from(canvas.getContext('2d')!.getImageData(150, 100, 12, 12).data))
  const first = await readFrame()
  await expect.poll(readFrame).not.toEqual(first)
  await expect(page.locator('[data-comparison-status]')).toBeEmpty()
  await expect(page.locator('[data-comparison-play]')).toBeHidden()
}

test('desktop guide animates without input and resumes after scrolling back', async ({ page }) => {
  await page.goto('/about/')
  await expectMotion(page)
  await page.locator('footer').scrollIntoViewIfNeeded()
  await expect(page.locator('[data-comparison-active]')).toHaveJSProperty('paused', true)
  await expect.poll(() => page.locator('[data-comparison-active]').evaluate(async (v: HTMLVideoElement) => {
    const before = v.currentTime
    await new Promise(resolve => setTimeout(resolve, 180))
    return v.currentTime === before
  })).toBe(true)
  await page.locator('.comparison-stage').scrollIntoViewIfNeeded()
  await expectMotion(page)
})

test.describe('phone guide', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('autoplays without a tap and keeps animating across effect changes', async ({ page }) => {
    await page.goto('/about/')
    await expectMotion(page)
    await page.getByRole('combobox', { name: 'Datamoshing effect' }).selectOption('transition')
    await expect(page.locator('[data-video-comparison]')).toHaveAttribute('data-comparison-current', 'transition')
    await expectMotion(page)
    await page.getByRole('slider').tap({ position: { x: 85, y: 70 } })
    await expect(page.getByRole('slider')).not.toHaveValue('50')
    await expectMotion(page)
  })

  test('animates even if autoplay is denied, switching to normal playback on touch', async ({ page }) => {
    await page.addInitScript(() => {
      // Model a browser that withholds both forms of autoplay until a gesture.
      const media = HTMLMediaElement.prototype
      const play = media.play
      let tapped = false
      document.addEventListener('pointerup', () => { tapped = true }, { capture: true })
      media.play = function () {
        if (tapped) return play.call(this)
        this.pause()
        this.removeAttribute('autoplay')
        return Promise.reject(new DOMException('Tap required', 'NotAllowedError'))
      }
    })
    await page.goto('/about/')
    await expect(page.locator('body')).not.toContainText(/press space/i)
    await expectMotion(page)
    await expect(page.locator('[data-comparison-active]')).toHaveJSProperty('paused', true)
    await page.getByRole('slider').tap()
    await expect(page.locator('[data-comparison-active]')).toHaveJSProperty('paused', false)
    await expectMotion(page)
  })

  test('reduced motion starts paused with touch playback available', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/about/')
    await expect(page.locator('[data-comparison-active]')).toHaveJSProperty('paused', true)
    await page.getByRole('button', { name: 'Play comparison' }).tap()
    await expectMotion(page)
  })
})
