import { deployment } from '@/lib/deployment'

export function landingSearch(search: Record<string, unknown>) {
  return deployment.landingSearch?.(search) ?? {}
}

export function landingHref(href: string, search: Record<string, unknown>) {
  const fields = Object.entries(landingSearch(search))
  if (!fields.length) return href
  const url = new URL(href, 'https://local.invalid')
  for (const [key, value] of fields) url.searchParams.set(key, value)
  return url.pathname + url.search + url.hash
}
