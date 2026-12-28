import { defineEndpoint } from './endpoint'
import { visit, type RouteSession, type WorkspaceTarget } from '@classy/contracts/navigation'
import { getSessionCookie } from 'better-auth/cookies'
import { authCookiePrefix, getAuth, authMethods } from '@/lib/auth'
import { assertUserActive, isSuperadminEmail } from '@/server/admin/service'
import { type ApiParamsContext, json, noContent, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import {
  getDefaultWorkspaceRouteForUser,
  getWorkspaceLandingRouteForWorkspaceId,
  resolveWorkspaceHandleForUser,
} from '@/server/workspace/view'
import { recordVisitForUser } from '@/server/workspace/visit'

import { getPublicNotePage } from '@/server/workspace/public-note'

async function routeSession(request: Request): Promise<RouteSession | null> {
  // Initializing the OAuth provider touches D1 even for a signed-out visitor.
  if (!getSessionCookie(request, { cookiePrefix: authCookiePrefix })) return null
  const session = await getAuth().api.getSession({ headers: request.headers })
  if (!session) return null
  const { id, name, email, handle, image } = session.user
  await assertUserActive(id)
  return { user: { id, name, email, handle: handle ?? null, image: image ?? null } }
}

export const navigation = [
  defineEndpoint('/api/navigation/public/:handle/notes/:noteId', {
    GET: withApiHandler<ApiParamsContext<{ handle: string, noteId: string }>>(async ({ params }) =>
      json(await getPublicNotePage(params.handle, params.noteId), { headers: { 'Cache-Control': 'private, no-store' } }),
    ),
  }),
  defineEndpoint('/api/navigation/session', {
    GET: withApiHandler(async ({ request }) => json(await routeSession(request))),
  }),
  defineEndpoint('/api/navigation/start', {
    GET: withApiHandler(async ({ request }) => json(await routeSession(request) ?? { methods: authMethods })),
  }),
  defineEndpoint('/api/navigation/auth-methods', { GET: () => json(authMethods) }),
  defineEndpoint('/api/navigation/admin', {
    GET: withApiHandler(async ({ request }) => {
      const session = await requireSession(request.headers)
      return json(session.user.emailVerified && isSuperadminEmail(session.user.email))
    }),
  }),
  defineEndpoint('/api/navigation/default', {
    GET: withApiHandler(async ({ request }) => {
      const session = await requireSession(request.headers)
      return json(await getDefaultWorkspaceRouteForUser(session.user.id))
    }),
  }),
  defineEndpoint('/api/navigation/workspaces/:handle', {
    GET: withApiHandler<ApiParamsContext<{ handle: string }>>(async ({ request, params }) => {
      const session = await requireSession(request.headers)
      const { id, handle } = await resolveWorkspaceHandleForUser(session.user.id, params.handle)
      return json({ id, handle } satisfies WorkspaceTarget)
    }),
  }),
  defineEndpoint('/api/navigation/landing/:workspaceId', {
    GET: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ request, params }) => {
      const session = await requireSession(request.headers)
      return json(await getWorkspaceLandingRouteForWorkspaceId(session.user.id, params.workspaceId))
    }),
  }),
  defineEndpoint('/api/navigation/visits', {
    POST: withApiHandler(async ({ request }) => {
      const session = await requireSession(request.headers)
      const data = await parseJsonBody(request, visit)
      await recordVisitForUser(session.user.id, data.workspaceId, data.resourceType, data.resourceId)
      return noContent()
    }),
  }),
]
