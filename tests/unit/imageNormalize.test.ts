import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  bucket: new Map<string, Buffer>(),
  puts: [] as { Key: string; ContentType: string }[],
  afterCallbacks: [] as (() => Promise<void>)[],
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}))

// An in-memory bucket: GetObject fails like R2 does when the key is wrong.
vi.mock('@aws-sdk/client-s3', () => {
  class GetObjectCommand { constructor(public input: { Key: string }) {} }
  class PutObjectCommand { constructor(public input: { Key: string; Body: Buffer; ContentType: string }) {} }
  class S3Client {
    async send(cmd: GetObjectCommand | PutObjectCommand) {
      if (cmd instanceof PutObjectCommand) {
        mocks.bucket.set(cmd.input.Key, cmd.input.Body)
        mocks.puts.push({ Key: cmd.input.Key, ContentType: cmd.input.ContentType })
        return {}
      }
      const body = mocks.bucket.get(cmd.input.Key)
      if (!body) throw Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' })
      return { Body: (async function* () { yield body })() }
    }
  }
  return { S3Client, GetObjectCommand, PutObjectCommand }
})
vi.mock('@sentry/nextjs', () => ({ captureException: mocks.captureException, captureMessage: mocks.captureMessage }))
vi.mock('next/server', () => ({ after: (fn: () => Promise<void>) => { mocks.afterCallbacks.push(fn) } }))

const { normalizeMediaAfterUpload } = await import('@/lib/image-normalize')
const { Media } = await import('@/collections/Media')

const OBJECT_KEY = '9122f707-f004-4577-b077-e6f45fdf9524'
const fetchMock = vi.fn()

const photo = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 30, g: 90, b: 200 } } })
    .extend({ top: 40, bottom: 40, left: 40, right: 40, background: '#ffffff' })

// What the background remover sends back: the subject on a transparent canvas.
const cutOut = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 4, background: { r: 30, g: 90, b: 200, alpha: 1 } } })
    .extend({ top: 60, bottom: 60, left: 60, right: 60, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer()

function payloadMock() {
  return { update: vi.fn().mockResolvedValue({}) } as unknown as Parameters<typeof normalizeMediaAfterUpload>[1] & {
    update: ReturnType<typeof vi.fn>
  }
}

beforeEach(() => {
  mocks.bucket.clear()
  mocks.puts.length = 0
  mocks.afterCallbacks.length = 0
  vi.stubEnv('R2_PUBLIC_URL', 'https://media.example.com')
  vi.stubEnv('R2_BUCKET', 'test-bucket')
  vi.stubEnv('MODAL_BG_REMOVE_URL', 'https://bg-remove.example.com')
  vi.stubEnv('CLOUDFLARE_ZONE_ID', '')
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('normalizing an uploaded image', () => {
  it('reads and overwrites an upload inside its object key folder', async () => {
    const key = `${OBJECT_KEY}/bottle.webp`
    mocks.bucket.set(key, await photo(475, 640).webp().toBuffer())
    fetchMock.mockResolvedValue(new Response(new Uint8Array(await cutOut(475, 640))))
    const payload = payloadMock()

    await normalizeMediaAfterUpload({ id: 187, filename: 'bottle.webp', _objectKey: OBJECT_KEY }, payload)

    expect(mocks.puts).toEqual([{ Key: key, ContentType: 'image/webp' }])
    expect(payload.update).toHaveBeenCalledWith(expect.objectContaining({
      id: 187,
      data: expect.objectContaining({ width: 1400, height: 1400 }),
    }))
  })

  it('sends the background remover a URL that includes the object key folder', async () => {
    mocks.bucket.set(`${OBJECT_KEY}/bottle #2.webp`, await photo(300, 300).webp().toBuffer())
    fetchMock.mockResolvedValue(new Response(new Uint8Array(await cutOut(300, 300))))

    await normalizeMediaAfterUpload({ id: 1, filename: 'bottle #2.webp', _objectKey: OBJECT_KEY }, payloadMock())

    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.image_url).toBe(`https://media.example.com/${OBJECT_KEY}/bottle%20%232.webp`)
  })

  it('still finds uploads made before Payload 3.92 at the bucket root', async () => {
    mocks.bucket.set('lid.png', await photo(500, 300).png().toBuffer())
    fetchMock.mockResolvedValue(new Response(new Uint8Array(await cutOut(500, 300))))

    await normalizeMediaAfterUpload({ id: 2, filename: 'lid.png', _objectKey: null }, payloadMock())

    expect(mocks.puts).toEqual([{ Key: 'lid.png', ContentType: 'image/png' }])
  })

  it('centres the product on a white 1400x1400 canvas at the chosen fill', async () => {
    mocks.bucket.set('wide.jpg', await photo(800, 400).jpeg().toBuffer())
    fetchMock.mockResolvedValue(new Response(new Uint8Array(await cutOut(800, 400))))

    await normalizeMediaAfterUpload({ id: 3, filename: 'wide.jpg', processingMode: 'wide' }, payloadMock())

    const out = mocks.bucket.get('wide.jpg')!
    const meta = await sharp(out).metadata()
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 1400, 1400])
    // Wide fills 35%: a 2:1 subject is 490px wide, so the corners stay white.
    const { data } = await sharp(out).extract({ left: 0, top: 0, width: 10, height: 10 }).raw().toBuffer({ resolveWithObject: true })
    expect(Math.min(...data)).toBeGreaterThan(245)
  })

  it('reports a failed background removal instead of hiding it, and still normalizes', async () => {
    mocks.bucket.set('cup.webp', await photo(400, 400).webp().toBuffer())
    fetchMock.mockResolvedValue(new Response('image not found', { status: 404 }))
    const payload = payloadMock()

    await normalizeMediaAfterUpload({ id: 4, filename: 'cup.webp' }, payload)

    expect(mocks.captureMessage).toHaveBeenCalledWith(expect.stringContaining('404'), expect.anything())
    expect(payload.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ width: 1400 }) }))
  })

  it('fails loudly when the file is not where the doc says it is', async () => {
    mocks.bucket.set(`${OBJECT_KEY}/bottle.webp`, await photo(300, 300).webp().toBuffer())

    await expect(
      normalizeMediaAfterUpload({ id: 5, filename: 'bottle.webp', _objectKey: 'some-other-folder' }, payloadMock()),
    ).rejects.toThrow('does not exist')
  })
})

describe('the media upload hook', () => {
  const afterChange = Media.hooks!.afterChange![0] as (args: unknown) => Promise<unknown>
  const run = (doc: Record<string, unknown>, operation = 'create', previousDoc?: Record<string, unknown>) =>
    afterChange({ doc, operation, previousDoc, req: { payload: payloadMock() } })

  it('normalizes a new upload from its object key folder', async () => {
    mocks.bucket.set(`${OBJECT_KEY}/bottle.webp`, await photo(300, 300).webp().toBuffer())
    fetchMock.mockResolvedValue(new Response(new Uint8Array(await cutOut(300, 300))))

    await run({ id: 7, filename: 'bottle.webp', _objectKey: OBJECT_KEY, normalizeImage: true })
    await Promise.all(mocks.afterCallbacks.map((fn) => fn()))

    expect(mocks.puts.map((p) => p.Key)).toEqual([`${OBJECT_KEY}/bottle.webp`])
    expect(mocks.captureException).not.toHaveBeenCalled()
  })

  it('reports to Sentry when normalizing fails after the response was sent', async () => {
    await run({ id: 8, filename: 'missing.webp', _objectKey: OBJECT_KEY, normalizeImage: true })
    await Promise.all(mocks.afterCallbacks.map((fn) => fn()))

    expect(mocks.captureException).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'NoSuchKey' }),
      expect.objectContaining({ extra: expect.objectContaining({ mediaId: 8, objectKey: OBJECT_KEY }) }),
    )
  })

  it('leaves images alone when normalizing is off, or on a plain edit', async () => {
    await run({ id: 9, filename: 'a.webp', normalizeImage: false })
    await run({ id: 9, filename: 'a.webp', normalizeImage: true }, 'update', { filename: 'a.webp' })
    expect(mocks.afterCallbacks).toHaveLength(0)
  })

  it('normalizes again when the file is replaced', async () => {
    await run({ id: 9, filename: 'b.webp', normalizeImage: true }, 'update', { filename: 'a.webp' })
    expect(mocks.afterCallbacks).toHaveLength(1)
  })
})
