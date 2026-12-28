import type { RouteSession } from '@classy/contracts/navigation'
import { fetchJson } from '@/lib/http'
import { parseAuthMethods, type AuthMethods } from './config'

export function getAccess() {
  return fetchJson<RouteSession | { methods: AuthMethods }>('/api/navigation/start')
}

export function getSession() {
  return fetchJson<RouteSession | null>('/api/navigation/session')
}

export function getConfiguredAuthMethods() {
  return fetchJson<unknown>('/api/navigation/auth-methods').then(parseAuthMethods)
}
