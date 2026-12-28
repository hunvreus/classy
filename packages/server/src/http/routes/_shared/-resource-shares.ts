import { z } from 'zod'

import { type ApiParamsContext, json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import {
  deleteUserShareForUser,
  listSharesForUser,
  revokeShareInviteForUser,
  setPublicShareForUser,
  upsertUserShareForUser,
} from '@/server/shares/service'
import { normalizeAccessLevel, type ResourceType } from '@/server/workspace/permissions'

const upsertUserShareSchema = z.object({
  accessLevel: z.enum(['view', 'comment', 'edit', 'full_access']),
  email: z.string().trim().email().optional(),
  granteeId: z.string().trim().min(1).optional(),
  inviteId: z.string().trim().min(1).optional(),
}).refine((value) => {
  const keys = [value.email, value.granteeId, value.inviteId].filter(Boolean)
  return keys.length === 1
}, {
  message: 'Exactly one target is required (email, granteeId, or inviteId)',
})

const deleteShareTargetSchema = z.object({
  granteeId: z.string().trim().min(1).optional(),
  inviteId: z.string().trim().min(1).optional(),
}).refine((value) => Boolean(value.granteeId || value.inviteId), {
  message: 'granteeId or inviteId is required',
})

const setPublicShareSchema = z.object({
  accessLevel: z.enum(['off', 'view', 'comment', 'edit']),
})

type ResourceShareContext = ApiParamsContext<Record<string, string>>

export function createResourceShareHandlers(
  resourceType: ResourceType,
  getResourceId: (params: Record<string, string>) => string,
  getWorkspaceId: (params: Record<string, string>) => string,
) {
  return {
    GET: withApiHandler<ResourceShareContext>(async ({ params, request }) => {
      const session = await requireSession(request.headers)
      return json(await listSharesForUser(session.user.id, getWorkspaceId(params), resourceType, getResourceId(params)))
    }),
    PUT: withApiHandler<ResourceShareContext>(async ({ params, request }) => {
      const session = await requireSession(request.headers)
      const body = await parseJsonBody(request, upsertUserShareSchema)

      const nextAccessLevel = normalizeAccessLevel(body.accessLevel)
      if (body.email) {
        return json(await upsertUserShareForUser(session.user.id, getWorkspaceId(params), resourceType, getResourceId(params), {
          email: body.email,
          accessLevel: nextAccessLevel,
        }))
      }

      if (body.granteeId) {
        return json(await upsertUserShareForUser(session.user.id, getWorkspaceId(params), resourceType, getResourceId(params), {
          granteeId: body.granteeId,
          accessLevel: nextAccessLevel,
        }))
      }

      return json(await upsertUserShareForUser(session.user.id, getWorkspaceId(params), resourceType, getResourceId(params), {
        inviteId: body.inviteId!,
        accessLevel: nextAccessLevel,
      }))
    }),
    DELETE: withApiHandler<ResourceShareContext>(async ({ params, request }) => {
      const session = await requireSession(request.headers)
      const body = await parseJsonBody(request, deleteShareTargetSchema)

      if (body.inviteId) {
        return json(await revokeShareInviteForUser(session.user.id, getWorkspaceId(params), resourceType, getResourceId(params), body.inviteId))
      }

      return json(await deleteUserShareForUser(session.user.id, getWorkspaceId(params), resourceType, getResourceId(params), body.granteeId ?? ''))
    }),
    PATCH: withApiHandler<ResourceShareContext>(async ({ params, request }) => {
      const session = await requireSession(request.headers)
      const body = await parseJsonBody(request, setPublicShareSchema)

      return json(await setPublicShareForUser(session.user.id, getWorkspaceId(params), resourceType, getResourceId(params), body.accessLevel))
    }),
  }
}
