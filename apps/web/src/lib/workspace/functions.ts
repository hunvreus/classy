import type { DefaultLanding, Landing, PublicNotePageData, Visit, WorkspaceTarget } from '@classy/contracts/navigation'
import { fetchJson } from '@/lib/http'

export function noteRoute(pathname: string) {
  return /^\/([\w-]+)\/notes\/([\w-]+)\/?$/.exec(pathname)
}

export function loadPublicNote(pathname: string) {
  const match = noteRoute(pathname)
  if (!match) return null
  return fetchJson<PublicNotePageData | null>(`/api/navigation/public/${match[1]}/notes/${match[2]}`, { cache: 'no-store' })
}

export function getDefaultWorkspaceRoute() {
  return fetchJson<DefaultLanding>('/api/navigation/default')
}

export function resolveWorkspaceRoute({ data }: { data: { workspaceHandle: string } }) {
  return fetchJson<WorkspaceTarget>('/api/navigation/workspaces/' + encodeURIComponent(data.workspaceHandle))
}

export function getWorkspaceLandingRoute({ data }: { data: { workspaceId: string } }) {
  return fetchJson<Landing | null>('/api/navigation/landing/' + encodeURIComponent(data.workspaceId))
}

export function recordWorkspaceVisit({ data }: { data: Visit }) {
  return fetchJson<void>('/api/navigation/visits', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
}
