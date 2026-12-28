import { sanitizeEntryName } from '@/lib/workspace/names'

export function normalizedFilePath(path: string) {
  return path.normalize('NFC').trim()
}

export function filePathIssue(value: string) {
  if (!value) return null
  if (value.length > 240) return 'length'
  if (value.startsWith('/') || value.includes('\\')) return 'relative'

  const segments = value.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    return 'empty'
  }

  if (
    segments.some((segment) =>
      segment.trim() !== segment ||
      segment !== sanitizeEntryName(segment, '') ||
      /[\u0000-\u001f\u007f:*?"<>|]/.test(segment),
    )
  ) {
    return 'name'
  }

  return null
}
