import { expect, test, type Locator, type Page } from '@playwright/test'
import { resolve } from 'node:path'

const a = 'clip-a.mp4'
const b = 'clip-b.mp4'
const validation = { timeout: 60_000 }

test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin
  await page.route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await page.goto('/')
  await expect(page.getByRole('dialog')).toBeVisible()
})

async function start(page: Page) {
  await page.getByRole('button', { name: 'Close getting started' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

// Use real File objects and the editor's normal decoder. Synthetic drag events
// cannot navigate by themselves, so also verify cancellation of browser defaults.
async function drop(target: Locator, ...names: string[]) {
  const prevented = await target.evaluate(async (element, names) => {
    const dataTransfer = new DataTransfer()
    for (const name of names) {
      if (name === 'broken.mp4') {
        dataTransfer.items.add(new File(['not a movie'], name, { type: 'video/mp4' }))
        continue
      }
      const response = await fetch('/datamosh-transition/' + name)
      if (!response.ok) throw new Error(`Missing test clip ${name}`)
      dataTransfer.items.add(new File([await response.blob()], name, { type: 'video/mp4' }))
    }
    function drag(type: string) {
      const event = new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true })
      element.dispatchEvent(event)
      return event.defaultPrevented
    }
    drag('dragenter')
    return { over: drag('dragover'), drop: drag('drop') }
  }, names)
  expect(prevented).toEqual({ over: true, drop: true })
}

const monitor = (page: Page) => page.locator('.editor-monitor-well')
const source = (page: Page, name: string) => page.locator('aside').getByText(name, { exact: true })
const replacement = (page: Page) => page.getByRole('alertdialog')

// Observe the entire import so a temporary dialog cannot disappear before the
// assertion. Both entry points must show progress in the editor itself.
async function watchFirstImport(page: Page) {
  const trace = await page.evaluateHandle(() => {
    const seen = { inline: false, dialog: false }
    const observer = new MutationObserver(() => {
      const status = document.querySelector('[aria-label="Editor activity"]')?.textContent ?? ''
      if (/Loading video engine|Preparing clip|Reading frame timestamps/.test(status)) seen.inline = true
      if (document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"]')) seen.dialog = true
    })
    observer.observe(document.body, {
      subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['open', 'role'],
    })
    return { observer, seen }
  })
  return async () => {
    await page.waitForFunction(() => {
      const stage = document.querySelector<HTMLElement>('.preview-comparison-stage')
      const result = stage?.querySelector<HTMLVideoElement>('[data-preview-pair]:not([aria-hidden]) .preview-comparison-result')
      return stage?.dataset.busy !== 'true' && result && result.readyState >= 2 && result.duration > 0
    }, undefined, validation)
    expect(await trace.evaluate(({ observer, seen }) => {
      observer.disconnect()
      return seen
    })).toEqual({ inline: true, dialog: false })
    await trace.dispose()
  }
}

async function accept(page: Page) {
  const dialog = replacement(page)
  await expect(dialog).toHaveCount(1)
  await dialog.getByRole('button', { name: /replace/i }).click()
  // Confirm should dismiss the warning immediately, even during validation.
  expect(await page.locator('dialog[open], [role="dialog"], [role="alertdialog"]').count()).toBe(0)
}

async function cancel(page: Page) {
  const dialog = replacement(page)
  await expect(dialog).toHaveCount(1)
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).toHaveCount(0)
}

test('a file dragged from disk onto the sprite loads and can be downloaded', async ({ page, browserName }, info) => {
  test.skip(browserName !== 'chromium', 'File-backed browser drag uses Chromium input events')
  await start(page)
  const sprite = page.locator('.dmosh-sprite canvas')
  await expect(sprite).toBeVisible()
  const rect = (await sprite.boundingBox())!
  const session = await page.context().newCDPSession(page)
  const point = {
    x: rect.x + rect.width / 2, y: rect.y + rect.height / 2,
    data: { items: [], files: [resolve('public/datamosh-transition', a)], dragOperationsMask: 1 },
  }
  await session.send('Input.dispatchDragEvent', { type: 'dragEnter', ...point })
  await session.send('Input.dispatchDragEvent', { type: 'dragOver', ...point })
  await expect(page.getByText('Drop a video', { exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('drop.png') })
  const expectPreview = await watchFirstImport(page)
  await session.send('Input.dispatchDragEvent', { type: 'drop', ...point })
  await session.detach()
  await expect(source(page, a)).toBeVisible(validation)
  await expect(page.getByText('Drop a video', { exact: true })).toHaveCount(0)
  await expectPreview()
  const download = page.waitForEvent('download', validation)
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  const result = await download
  expect(result.suggestedFilename()).toMatch(/\.mp4$/i)
  expect(await result.failure()).toBeNull()
})

test('the phone picker warns before replacing and Escape keeps the clip', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await start(page)
  const picker = page.getByLabel('Browse video', { exact: true })
  const expectPreview = await watchFirstImport(page)
  await picker.setInputFiles('public/datamosh-transition/' + a)
  await expectPreview()
  await page.getByRole('button', { name: 'Clip', exact: true }).click()
  await expect(page.getByText(a, { exact: true })).toBeVisible()
  await picker.setInputFiles('public/datamosh-transition/' + b)
  const warning = replacement(page)
  await expect(warning).toBeVisible()
  await expect(warning.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await expect(warning.getByRole('button', { name: 'Replace clip' })).toBeInViewport()
  expect(await warning.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('phone-warning.png') })
  await page.keyboard.press('Escape')
  await expect(warning).toHaveCount(0)
  await expect(page.getByText(a, { exact: true })).toBeVisible()
  await expect(page.getByText(b, { exact: true })).toHaveCount(0)
})

test('a drop on first-run help stays in the editor, and dropping several files imports none', async ({ page }) => {
  const url = page.url()
  await drop(page.getByRole('dialog'), a)
  await expect(page).toHaveURL(url)
  await expect(page.getByRole('dialog')).toBeVisible()
  await start(page)
  await expect(source(page, a)).toHaveCount(0)
  await drop(page.locator('header'), a, b)
  await expect(page.getByRole('alert')).toContainText(/video|one file/i)
  await expect(replacement(page)).toHaveCount(0)
  await expect(source(page, a)).toHaveCount(0)
  await expect(source(page, b)).toHaveCount(0)
})

test('whole-window import, cancel, picker cancel and one confirmed source-row replacement', async ({ page }) => {
  await start(page)
  const expectPreview = await watchFirstImport(page)
  await drop(monitor(page), a)
  await expect(source(page, a)).toBeVisible(validation)
  await expectPreview()
  const section = page.getByRole('spinbutton', { name: 'Section in', exact: true })
  await expect(section).toBeVisible(validation)
  await section.fill('8')
  await drop(monitor(page), b)
  await cancel(page)
  await expect(source(page, a)).toBeVisible()
  await expect(section).toHaveValue('8')
  const picker = page.getByLabel('Browse video', { exact: true })
  await picker.setInputFiles('public/datamosh-transition/' + b)
  await cancel(page)
  await expect(section).toHaveValue('8')
  // A single drop bubbles through both the occupied row and the window.
  await drop(picker, b)
  await accept(page)
  await expect(source(page, b)).toBeVisible(validation)
  await expect(source(page, a)).toHaveCount(0)
  await expect(section).toHaveValue('0', validation)
  await expect(replacement(page)).toHaveCount(0)
})

test('confirmed but undecodable MP4 leaves the current clip and edit intact', async ({ page }) => {
  await start(page)
  await drop(monitor(page), a)
  const section = page.getByRole('spinbutton', { name: 'Section in', exact: true })
  await expect(section).toBeVisible(validation)
  await section.fill('7')
  await drop(monitor(page), 'broken.mp4')
  await accept(page)
  await expect(page.getByRole('alert')).toContainText(/video/i, validation)
  await expect(source(page, a)).toBeVisible()
  await expect(source(page, 'broken.mp4')).toHaveCount(0)
  await expect(section).toHaveValue('7')
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled()
})

test('transition drops fill B once, preserve A and ask before replacing either populated slot', async ({ page }) => {
  await start(page)
  await page.getByRole('button', { name: 'I-frame removal', exact: true }).click()
  await drop(monitor(page), a)
  await expect(source(page, a)).toBeVisible(validation)
  const slotB = page.getByLabel('Browse clip B', { exact: true })
  await drop(slotB, b)
  await expect(source(page, b)).toBeVisible(validation)
  await expect(source(page, a)).toBeVisible()
  await expect(replacement(page)).toHaveCount(0)
  await drop(slotB, a)
  await cancel(page)
  await expect(source(page, b)).toBeVisible()
  await page.getByRole('button', { name: 'Remove B', exact: true }).click()
  await drop(monitor(page), b)
  await expect(replacement(page).getByRole('button', { name: 'Replace A' })).toBeVisible()
  await replacement(page).getByRole('button', { name: 'Add B' }).click()
  await expect(source(page, b)).toBeVisible(validation)
  await expect(source(page, a)).toBeVisible()
  await drop(monitor(page), 'broken.mp4')
  await cancel(page)
  await expect(source(page, a)).toBeVisible()
  await expect(source(page, b)).toBeVisible()
  await expect(page.getByRole('slider', { name: 'Removal window' })).toHaveValue('25')
  const preview = page.locator('[data-preview-pair]:not([aria-hidden]) .preview-comparison-result')
  // A has 38 frames. The first 25% of B's 84 frames contains only the cut I-frame.
  // WebKit reports the MP4 duration rounded to the nearest millisecond.
  await expect.poll(() => preview.evaluate((v: HTMLVideoElement) => v.duration), validation)
    .toBeCloseTo((38 + 84 - 1) / 24, 3)
})
