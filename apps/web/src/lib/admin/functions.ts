import { fetchJson } from '@/lib/http'

export function canAccessAdminRoute() {
  return fetchJson<boolean>('/api/navigation/admin')
}
