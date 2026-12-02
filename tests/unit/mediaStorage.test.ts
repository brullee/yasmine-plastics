import { describe, expect, it, vi } from 'vitest'
import type { Config, Field } from 'payload'

vi.mock('next/server', () => ({ after: vi.fn() }))
vi.stubEnv('R2_PUBLIC_URL', 'https://media.example.com')

const { mediaKey, mediaURL, mediaStorage } = await import('@/lib/media-storage')
const { Media } = await import('@/collections/Media')
const { getStorageFilePath, resolveSignedURLKey } = await import('@payloadcms/plugin-cloud-storage/utilities')

const OBJECT_KEY = '9122f707-f004-4577-b077-e6f45fdf9524'

describe('media object keys and URLs', () => {
  it('finds an upload made before Payload 3.92 at the bucket root', () => {
    expect(mediaKey({ filename: 'lid.webp', _objectKey: null })).toBe('lid.webp')
  })

  it('finds a newer upload inside its own object key folder', () => {
    expect(mediaKey({ filename: 'lid.webp', _objectKey: OBJECT_KEY })).toBe(`${OBJECT_KEY}/lid.webp`)
  })

  it('puts a configured prefix in front of the object key folder', () => {
    expect(mediaKey({ filename: 'lid.webp', prefix: 'media', _objectKey: OBJECT_KEY })).toBe(`media/${OBJECT_KEY}/lid.webp`)
  })

  it('encodes characters that would break the URL but keeps the folder slash', () => {
    expect(mediaURL(`${OBJECT_KEY}/lid #2 أبيض.webp`)).toBe(
      `https://media.example.com/${OBJECT_KEY}/lid%20%232%20${encodeURIComponent('أبيض')}.webp`,
    )
  })
})

// These run Payload's own storage plugin, so a dependency bump that moves files again
// fails here instead of on the live site.
describe('contract with the installed storage plugin', () => {
  async function urlFieldAfterRead() {
    const config = await mediaStorage()({ collections: [Media] } as unknown as Config)
    const media = config.collections!.find((c) => c.slug === 'media')!
    const url = media.fields.find((f: Field) => 'name' in f && f.name === 'url') as Field & {
      hooks: { afterRead: ((args: unknown) => Promise<string>)[] }
    }
    return url.hooks.afterRead[0]
  }

  it('reads a stored file from the same key we read and write', async () => {
    for (const doc of [
      { filename: 'lid.webp', _objectKey: OBJECT_KEY },
      { filename: 'lid.webp', _objectKey: null },
    ]) {
      const pluginKey = await getStorageFilePath({ doc, filename: doc.filename } as unknown as Parameters<typeof getStorageFilePath>[0])
      expect(pluginKey).toBe(mediaKey(doc))
    }
  })

  it('writes a browser upload to the key we later read it from', async () => {
    const req = {
      payload: {
        secret: 'test-secret',
        // No existing file with this name, so the plugin keeps it unchanged.
        db: { findOne: vi.fn().mockResolvedValue(null) },
        collections: { media: { config: Media } },
      },
    }
    const { fileKey, _objectKey, sanitizedFilename } = await resolveSignedURLKey({
      collectionSlug: 'media',
      filename: 'lid.webp',
      req,
    } as unknown as Parameters<typeof resolveSignedURLKey>[0])
    expect(mediaKey({ filename: sanitizedFilename, _objectKey })).toBe(fileKey)
  })

  it('gives the admin and the site a URL that includes the object key folder', async () => {
    const afterRead = await urlFieldAfterRead()
    const url = await afterRead({ data: { filename: 'lid.webp', _objectKey: OBJECT_KEY }, value: undefined })
    expect(url).toBe(`https://media.example.com/${OBJECT_KEY}/lid.webp`)
  })

  it('keeps URLs for uploads made before Payload 3.92 at the bucket root', async () => {
    const afterRead = await urlFieldAfterRead()
    const url = await afterRead({ data: { filename: 'lid.webp' }, value: undefined })
    expect(url).toBe('https://media.example.com/lid.webp')
  })
})
