import { build } from 'esbuild'
import path from 'path'
import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'

// Logging into the admin needs a real account, so this mounts Payload's own Dropzone
// with our compressor instead. A Payload bump that changes how drops work fails here.
let bundle = ''

test.beforeAll(async () => {
  const out = await build({
    entryPoints: [path.join(__dirname, 'harness/upload-dropzone.tsx')],
    bundle: true,
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty', '.scss': 'empty' },
    define: { 'process.env.NODE_ENV': '"development"' },
    logLevel: 'silent',
  })
  bundle = out.outputFiles[0].text
})

async function open(page: Page, hash = '') {
  await page.route('http://harness.test/**', route =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  )
  await page.goto(`http://harness.test/${hash}`)
  await page.addScriptTag({ content: bundle })
  await page.locator('#box').waitFor()
}

// Fires a drop or paste carrying a PNG at the given element, or at the page body.
async function send(page: Page, kind: 'drop' | 'paste', selector: string | null) {
  await page.evaluate(async ({ kind, selector }) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 40
    canvas.getContext('2d')!.fillRect(0, 0, 20, 20)
    const blob = await new Promise<Blob>(r => canvas.toBlob(b => r(b!), 'image/png'))
    const dt = new DataTransfer()
    dt.items.add(new File([blob], 'photo.png', { type: 'image/png' }))
    const target = selector ? document.querySelector(selector)! : document.body
    if (kind === 'drop') {
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
    } else {
      ;(document.activeElement as HTMLElement | null)?.blur()
      target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }))
    }
  }, { kind, selector })
}

const received = (page: Page) => page.waitForFunction(() => window.received).then(h => h.jsonValue())

test('an image dropped on the upload box arrives compressed to WebP', async ({ page }) => {
  await open(page)
  await send(page, 'drop', '#box')
  expect(await received(page)).toBe('input:photo.webp|image/webp')
})

test('an image dropped beside the upload box still reaches it', async ({ page }) => {
  await open(page)
  await send(page, 'drop', '#outside')
  expect(await received(page)).toBe('input:photo.webp|image/webp')
})

test('Ctrl+V uploads a pasted image without first clicking into the upload box', async ({ page }) => {
  await open(page)
  await send(page, 'paste', null)
  expect(await received(page)).toBe('input:photo.webp|image/webp')
})

test('a relationship field dropzone without a file input gets the compressed image too', async ({ page }) => {
  await open(page, '#field')
  await send(page, 'paste', null)
  expect(await received(page)).toBe('dropzone:photo.webp|image/webp')
})

test('pasting an image into a text box leaves it alone', async ({ page }) => {
  await open(page)
  await send(page, 'paste', '#notes')
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => window.received ?? null)).toBeNull()
})
