import { extname } from 'node:path'
import {
  defaultAllowedFileCategories,
  fileTypeForExtension,
  type AllowedFileCategories,
  type FileCategory,
} from '@/lib/workspace/file-types'
import { ApiError } from '@/server/api-error'

const maxBytes: Record<FileCategory, number> = {
  images: readUploadLimitBytes('UPLOAD_MAX_IMAGE_MB', 20),
  documents: readUploadLimitBytes('UPLOAD_MAX_DOCUMENT_MB', 50),
  audio: readUploadLimitBytes('UPLOAD_MAX_AUDIO_MB', 100),
  video: readUploadLimitBytes('UPLOAD_MAX_VIDEO_MB', 500),
}

export function normalizeFileName(value: string) {
  const normalized = value
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()

  if (!normalized || normalized === '.' || normalized === '..') {
    throw new ApiError(400, 'File name is required')
  }

  if (normalized.length > 180) {
    throw new ApiError(400, 'File name is too long')
  }

  return normalized
}

export function validateDriveFile(name: string, size: number, allowed: Partial<AllowedFileCategories> = {}) {
  if (normalizeFileName(name) !== name || /^[.~]/.test(name) || /[\x00-\x1f]/.test(name)
    || new TextEncoder().encode(name).length > 180) throw new ApiError(400, 'Invalid file name', undefined, 'invalid_name')
  return validateFile(name, size, { ...defaultAllowedFileCategories, ...allowed })
}

export function validateFile(name: string, size: number, allowed: AllowedFileCategories, contentType?: string | null) {
  const type = fileTypeForExtension(extname(name).slice(1).toLowerCase(), contentType)
  if (!type) {
    throw new ApiError(400, 'Unsupported file type', undefined, 'unsupported_type')
  }

  const { category } = type
  if (!allowed[category]) {
    throw new ApiError(400, `${categoryLabel(category)} uploads are disabled for this workspace`, undefined, 'uploads_disabled')
  }
  assertAllowedSize(size, maxBytes[category])
  return type
}

function categoryLabel(category: FileCategory) {
  if (category === 'images') return 'Image'
  if (category === 'documents') return 'Document'
  if (category === 'audio') return 'Audio'
  return 'Video'
}

function assertAllowedSize(size: number, maxBytes: number) {
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new ApiError(400, 'File is empty')
  }

  if (size > maxBytes) {
    throw new ApiError(400, `File is too large. Maximum size is ${Math.floor(maxBytes / 1024 / 1024)}MB.`, undefined, 'file_too_large')
  }
}

export function validateAttachment(bytes: Buffer, type: { category: FileCategory, mimeType: string }) {
  assertAllowedSize(bytes.length, maxBytes[type.category])
  assertFileBytes(bytes, type.mimeType)
}

export function assertFileBytes(bytes: Buffer, mimeType: string) {
  if (mimeType === 'image/png' && !bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    throw new ApiError(400, 'Invalid PNG file')
  }

  if (mimeType === 'image/jpeg' && (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff)) {
    throw new ApiError(400, 'Invalid JPG file')
  }

  if (mimeType === 'image/gif' && !bytes.subarray(0, 6).toString('ascii').match(/^GIF8[79]a$/)) {
    throw new ApiError(400, 'Invalid GIF file')
  }

  if (mimeType === 'image/webp' && (bytes.subarray(0, 4).toString('ascii') !== 'RIFF' || bytes.subarray(8, 12).toString('ascii') !== 'WEBP')) {
    throw new ApiError(400, 'Invalid WEBP file')
  }

  if (mimeType === 'application/pdf' && bytes.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new ApiError(400, 'Invalid PDF file')
  }

  if (mimeType === 'image/svg+xml' && !bytes.subarray(0, 2048).toString('utf8').toLowerCase().includes('<svg')) {
    throw new ApiError(400, 'Invalid SVG file')
  }
}

function readUploadLimitBytes(name: string, defaultMegabytes: number) {
  const raw = process.env[name]?.trim()
  if (!raw) {
    return defaultMegabytes * 1024 * 1024
  }

  const megabytes = Number(raw)
  if (!Number.isFinite(megabytes) || megabytes <= 0) {
    console.warn(`${name} must be a positive number. Falling back to ${defaultMegabytes}MB.`)
    return defaultMegabytes * 1024 * 1024
  }

  return Math.floor(megabytes * 1024 * 1024)
}
