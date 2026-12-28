import { isInternalPath } from '@/lib/app-navigation'

export function normalizeRedirectTarget(value: string | undefined) {
  if (!value) {
    return '/'
  }

  if (isInternalPath(value)) {
    return value
  }

  try {
    const url = new URL(value)
    const target = `${url.pathname}${url.search}${url.hash}` || '/'
    return isInternalPath(target) ? target : '/'
  } catch {
    return '/'
  }
}
