import sharp from 'sharp'
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import * as Sentry from '@sentry/nextjs'
import type { BasePayload } from 'payload'
import { mediaKey, mediaURL, type StoredMedia } from '@/lib/media-storage'

const TARGET_SIZE     = 1400
const FILL_STANDARD   = 0.65
const FILL_SPACIOUS   = 0.55
const FILL_TINY       = 0.35

function s3Client() {
  return new S3Client({
    region: 'auto',
    endpoint: process.env.R2_ENDPOINT ?? '',
    credentials: {
      accessKeyId:     process.env.R2_ACCESS_KEY_ID     ?? '',
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? '',
    },
  })
}

async function removeBackground(imageUrl: string): Promise<Buffer | null> {
  const modalUrl = process.env.MODAL_BG_REMOVE_URL
  if (!modalUrl) return null

  console.log(`[image-normalize] Calling Modal: ${imageUrl}`)
  try {
    const res = await fetch(modalUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image_url: imageUrl }),
      signal: AbortSignal.timeout(180_000),
    })
    console.log(`[image-normalize] Modal responded: ${res.status}`)
    if (!res.ok) {
      const body = await res.text()
      console.error(`[image-normalize] Modal error body: ${body}`)
      // Normalizing goes on without it, so this is the only trace the admin won't see.
      Sentry.captureMessage(`Background removal failed: ${res.status} ${body.slice(0, 200)}`, { level: 'error', extra: { imageUrl } })
      return null
    }
    return Buffer.from(await res.arrayBuffer())
  } catch (err) {
    console.error('[image-normalize] Modal fetch error:', err)
    Sentry.captureException(err, { extra: { imageUrl } })
    return null
  }
}

type OutputFormat = 'webp' | 'jpeg' | 'png'

// Payload can't rename the file, so encode in the format its name says.
function formatFromFilename(filename: string): OutputFormat {
  const ext = filename.split('.').pop()?.toLowerCase()
  if (ext === 'png') return 'png'
  if (ext === 'jpg' || ext === 'jpeg') return 'jpeg'
  return 'webp'
}

async function normalizeBuffer(input: Buffer, format: OutputFormat, gentle = false, fillPercent = FILL_STANDARD): Promise<Buffer> {
  const subjectMax = Math.round(TARGET_SIZE * fillPercent)

  // Auto-rotate based on EXIF orientation, then strip the tag
  input = await sharp(input).rotate().toBuffer()

  const meta = await sharp(input).metadata()
  // sharp reports these as two separate, independent fields — channels is 4 for both
  // CMYK (no alpha) and RGBA (alpha) images, so deriving hasAlpha from it misclassifies
  // any CMYK-sourced photo as having alpha and routes it into the wrong trim path below.
  const hasAlpha = meta.hasAlpha ?? false

  let toProcess: Buffer
  if (hasAlpha) {
    // BG removal produced an alpha channel — always trim on transparency.
    // Standard = tighter crop (threshold 20), Gentle = looser (threshold 10).
    // Color-based trimming after flattening to white clips colored product edges.
    toProcess = await sharp(input).trim({ threshold: gentle ? 10 : 20 }).toBuffer()
  } else {
    // No alpha (BG removal skipped) — trim white border by colour.
    toProcess = await sharp(input)
      .trim({ background: { r: 255, g: 255, b: 255 }, threshold: 35 })
      .toBuffer()
  }

  const { width = 1, height = 1 } = await sharp(toProcess).metadata()

  const scale = Math.min(subjectMax / width, subjectMax / height)
  const newW  = Math.round(width  * scale)
  const newH  = Math.round(height * scale)

  const resized = await sharp(toProcess).resize(newW, newH).toBuffer()

  return sharp({
    create: {
      width:      TARGET_SIZE,
      height:     TARGET_SIZE,
      channels:   3,
      background: { r: 255, g: 255, b: 255 },
    },
  })
    .composite([{
      input: resized,
      top:  Math.round((TARGET_SIZE - newH) / 2),
      left: Math.round((TARGET_SIZE - newW) / 2),
    }])
    .toFormat(format, format === 'png' ? {} : { quality: 92 })
    .toBuffer()
}

export type ProcessingMode = 'standard' | 'gentle' | 'wide'

export type NormalizableMedia = StoredMedia & {
  id: number | string
  processingMode?: ProcessingMode | null
}

export async function normalizeMediaAfterUpload(media: NormalizableMedia, payload: BasePayload) {
  const { filename, id: docId } = media
  const processingMode = media.processingMode ?? 'standard'
  const key = mediaKey(media)
  const gentle = processingMode !== 'standard'
  const fillPercent = processingMode === 'gentle' ? FILL_SPACIOUS : processingMode === 'wide' ? FILL_TINY : FILL_STANDARD
  console.log(`[image-normalize] START ${key} [${processingMode}]`)

  const s3     = s3Client()
  const bucket = process.env.R2_BUCKET ?? ''

  const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
  const chunks: Buffer[] = []
  for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
    chunks.push(Buffer.from(chunk))
  }
  let imageBuffer: Buffer = Buffer.concat(chunks)

  const imageUrl = mediaURL(key)
  const t0 = Date.now()
  const bgRemoved = await removeBackground(imageUrl)
  if (bgRemoved) {
    console.log(`[image-normalize] BG removed in ${Date.now() - t0}ms (${(bgRemoved.length / 1024).toFixed(0)} KB)`)
    imageBuffer = bgRemoved
  }

  const t1 = Date.now()
  const format = formatFromFilename(filename)
  const normalized = await normalizeBuffer(imageBuffer, format, gentle, fillPercent)
  const normMeta = await sharp(normalized).metadata()
  console.log(`[image-normalize] Done in ${Date.now() - t1}ms → ${normMeta.width}x${normMeta.height} (${(normalized.length / 1024).toFixed(0)} KB)`)

  await s3.send(new PutObjectCommand({
    Bucket:      bucket,
    Key:         key,
    Body:        normalized,
    ContentType: `image/${format}`,
  }))

  await payload.update({
    collection: 'media',
    id:         docId,
    data:       { width: normMeta.width, height: normMeta.height, filesize: normalized.length },
  })

  const zoneId  = process.env.CLOUDFLARE_ZONE_ID
  const cfToken = process.env.CLOUDFLARE_API_TOKEN
  if (zoneId && cfToken) {
    await fetch(`https://api.cloudflare.com/client/v4/zones/${zoneId}/purge_cache`, {
      method:  'POST',
      headers: { 'Authorization': `Bearer ${cfToken}`, 'Content-Type': 'application/json' },
      body:    JSON.stringify({ files: [imageUrl] }),
    }).catch(err => console.error('[image-normalize] Cache purge failed:', err))
  }

  console.log(`[image-normalize] DONE ${key}`)
}
