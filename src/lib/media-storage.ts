import { s3Storage } from '@payloadcms/storage-s3'

// The storage fields Payload keeps on a media doc. Uploads since Payload 3.92 live under
// a per-upload `_objectKey` folder; older ones sit at the bucket root.
export type StoredMedia = {
  filename: string
  prefix?: string | null
  _objectKey?: string | null
}

export function mediaFolder({ prefix, _objectKey }: Omit<StoredMedia, 'filename'>): string {
  return [prefix, _objectKey].filter(Boolean).join('/')
}

export function mediaKey(media: StoredMedia): string {
  const folder = mediaFolder(media)
  return folder ? `${folder}/${media.filename}` : media.filename
}

// Encode each segment so a '#' in a filename doesn't truncate the URL, but keep the slashes.
export function mediaURL(key: string): string {
  const path = key.split('/').map(encodeURIComponent).join('/')
  return `${process.env.R2_PUBLIC_URL ?? ''}/${path}`
}

export function mediaStorage() {
  return s3Storage({
    clientUploads: true,
    collections: {
      media: {
        // The plugin passes the object's folder (prefix + _objectKey) as `prefix`.
        generateFileURL: ({ filename, prefix }) => mediaURL(prefix ? `${prefix}/${filename}` : filename),
      },
    },
    bucket: process.env.R2_BUCKET ?? '',
    config: {
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID ?? '',
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? '',
      },
      region: 'auto',
      endpoint: process.env.R2_ENDPOINT ?? '',
    },
  })
}
