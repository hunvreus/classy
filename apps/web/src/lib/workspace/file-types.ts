import type { FileCategory } from '@classy/contracts/workspace-config'
export type { FileCategory } from '@classy/contracts/workspace-config'

export const workspaceFileType = 'application/x-classy-file'

export type FileKind = 'image' | 'document' | 'audio' | 'video'

type FileTypeDefinition = {
  category: FileCategory
  extension: string
  insert: 'embed' | 'link'
  kind: FileKind
  mimeType: string
  preview: 'image' | 'audio' | 'video' | 'pdf' | 'metadata'
}

export type AllowedFileCategories = Record<FileCategory, boolean>

export const defaultAllowedFileCategories: AllowedFileCategories = {
  images: true,
  documents: true,
  audio: true,
  video: true,
}

export const fileCategoryLabels: Record<FileCategory, string> = {
  images: 'Images',
  documents: 'Documents',
  audio: 'Audio',
  video: 'Video',
}

const fileTypeDefinitions: Array<FileTypeDefinition> = [
  { category: 'images', extension: 'avif', insert: 'embed', kind: 'image', mimeType: 'image/avif', preview: 'image' },
  { category: 'images', extension: 'bmp', insert: 'embed', kind: 'image', mimeType: 'image/bmp', preview: 'image' },
  { category: 'images', extension: 'gif', insert: 'embed', kind: 'image', mimeType: 'image/gif', preview: 'image' },
  { category: 'images', extension: 'jpeg', insert: 'embed', kind: 'image', mimeType: 'image/jpeg', preview: 'image' },
  { category: 'images', extension: 'jpg', insert: 'embed', kind: 'image', mimeType: 'image/jpeg', preview: 'image' },
  { category: 'images', extension: 'png', insert: 'embed', kind: 'image', mimeType: 'image/png', preview: 'image' },
  { category: 'images', extension: 'svg', insert: 'embed', kind: 'image', mimeType: 'image/svg+xml', preview: 'image' },
  { category: 'images', extension: 'webp', insert: 'embed', kind: 'image', mimeType: 'image/webp', preview: 'image' },
  { category: 'documents', extension: 'csv', insert: 'link', kind: 'document', mimeType: 'text/csv', preview: 'metadata' },
  { category: 'documents', extension: 'doc', insert: 'link', kind: 'document', mimeType: 'application/msword', preview: 'metadata' },
  { category: 'documents', extension: 'docx', insert: 'link', kind: 'document', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', preview: 'metadata' },
  { category: 'documents', extension: 'pdf', insert: 'link', kind: 'document', mimeType: 'application/pdf', preview: 'metadata' },
  { category: 'documents', extension: 'ppt', insert: 'link', kind: 'document', mimeType: 'application/vnd.ms-powerpoint', preview: 'metadata' },
  { category: 'documents', extension: 'pptx', insert: 'link', kind: 'document', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', preview: 'metadata' },
  { category: 'documents', extension: 'rtf', insert: 'link', kind: 'document', mimeType: 'application/rtf', preview: 'metadata' },
  { category: 'documents', extension: 'tsv', insert: 'link', kind: 'document', mimeType: 'text/tab-separated-values', preview: 'metadata' },
  { category: 'documents', extension: 'txt', insert: 'link', kind: 'document', mimeType: 'text/plain', preview: 'metadata' },
  { category: 'documents', extension: 'xls', insert: 'link', kind: 'document', mimeType: 'application/vnd.ms-excel', preview: 'metadata' },
  { category: 'documents', extension: 'xlsx', insert: 'link', kind: 'document', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', preview: 'metadata' },
  { category: 'audio', extension: '3gp', insert: 'link', kind: 'audio', mimeType: 'audio/3gpp', preview: 'metadata' },
  { category: 'audio', extension: 'flac', insert: 'link', kind: 'audio', mimeType: 'audio/flac', preview: 'metadata' },
  { category: 'audio', extension: 'm4a', insert: 'embed', kind: 'audio', mimeType: 'audio/mp4', preview: 'audio' },
  { category: 'audio', extension: 'mp3', insert: 'embed', kind: 'audio', mimeType: 'audio/mpeg', preview: 'audio' },
  { category: 'audio', extension: 'ogg', insert: 'embed', kind: 'audio', mimeType: 'audio/ogg', preview: 'audio' },
  { category: 'audio', extension: 'wav', insert: 'embed', kind: 'audio', mimeType: 'audio/wav', preview: 'audio' },
  { category: 'audio', extension: 'webm', insert: 'embed', kind: 'audio', mimeType: 'audio/webm', preview: 'audio' },
  { category: 'video', extension: 'mkv', insert: 'link', kind: 'video', mimeType: 'video/x-matroska', preview: 'metadata' },
  { category: 'video', extension: 'mov', insert: 'embed', kind: 'video', mimeType: 'video/quicktime', preview: 'video' },
  { category: 'video', extension: 'mp4', insert: 'embed', kind: 'video', mimeType: 'video/mp4', preview: 'video' },
  { category: 'video', extension: 'ogv', insert: 'embed', kind: 'video', mimeType: 'video/ogg', preview: 'video' },
  { category: 'video', extension: 'webm', insert: 'embed', kind: 'video', mimeType: 'video/webm', preview: 'video' },
]

export const fileTypeByExtension = new Map(fileTypeDefinitions.map((type) => [type.extension, type]))

export function fileTypeForExtension(extension: string, contentType?: string | null) {
  const matches = fileTypeDefinitions.filter((type) => type.extension === extension)
  if (matches.length === 0) {
    return null
  }

  const normalizedContentType = contentType?.trim().toLowerCase()
  if (normalizedContentType) {
    const exact = matches.find((type) => type.mimeType === normalizedContentType)
    if (exact) {
      return exact
    }

    const family = normalizedContentType.split('/')[0]
    const familyMatch = matches.find((type) => type.mimeType.startsWith(`${family}/`))
    if (familyMatch) {
      return familyMatch
    }
  }

  return matches[0]
}

function extensionsForCategories(allowed: AllowedFileCategories) {
  return fileTypeDefinitions
    .filter((type) => allowed[type.category])
    .map((type) => type.extension)
}

export function allowedCategories(input?: Partial<AllowedFileCategories> | null): AllowedFileCategories {
  return {
    ...defaultAllowedFileCategories,
    ...input,
  }
}

export function imageOnlyCategories(input?: Partial<AllowedFileCategories> | null): AllowedFileCategories {
  return {
    audio: false,
    documents: false,
    images: allowedCategories(input).images,
    video: false,
  }
}

export function acceptValueForCategories(allowed: AllowedFileCategories) {
  return extensionsForCategories(allowed)
    .map((extension) => `.${extension}`)
    .join(',')
}

export function uploadPreflightError(file: File, allowed: AllowedFileCategories) {
  const extension = file.name.split('.').at(-1)?.toLowerCase()
  if (!extension || extension === file.name.toLowerCase()) {
    return `Unsupported file type: ${file.name}`
  }

  const type = fileTypeForExtension(extension, file.type)
  if (!type) {
    return `Unsupported file type: ${file.name}`
  }

  if (!allowed[type.category]) {
    return `${fileCategoryLabels[type.category]} uploads are disabled for this workspace`
  }

  return null
}
