import { fetchJson } from '@/lib/http'
import type { UserConfig } from '@/lib/user/config'

export type Profile = {
  config: UserConfig
  email: string
  handle: string | null
  id: string
  identities: Array<{
    provider: 'Email' | 'Google' | 'GitHub'
    value: string
  }>
  image: string | null
  name: string
}

export function loadProfile() {
  return fetchJson<Profile>('/api/user')
}

export type ProfilePatch = { name?: string; handle?: string; image?: string | File | null }

export async function updateProfile(userId: string, input: ProfilePatch) {
  const image = input.image instanceof File ? await uploadProfileAvatar(userId, input.image) : input.image
  return fetchJson<Profile>('/api/user', {
    body: JSON.stringify({ ...input, image }),
    headers: { 'Content-Type': 'application/json', 'X-Classy-Account': userId },
    method: 'PATCH',
  })
}

export function updateUserConfig(userId: string, config: UserConfig) {
  return fetchJson<Profile>('/api/user/config', {
    body: JSON.stringify({ config }),
    headers: { 'Content-Type': 'application/json', 'X-Classy-Account': userId },
    method: 'PATCH',
  })
}

async function uploadProfileAvatar(userId: string, file: File) {
  const body = new FormData()
  body.set('file', file)
  const { url } = await fetchJson<{ url: string }>('/api/user/avatar', { body, headers: { 'X-Classy-Account': userId }, method: 'POST' })
  return url
}

export function readViewPreference() {
  return fetchJson<{ enabled: boolean }>('/api/user/note-views')
}

export function setViewPreference(enabled: boolean) {
  return fetchJson<{ enabled: boolean }>('/api/user/note-views', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  })
}
