import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { type ApiParamsContext, json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { updateFileFavoriteForUser } from '@/server/files/service'
import { updateFolderFavoriteForUser } from '@/server/workspace/folder'
import { updateNoteFavoriteForUser } from '@/server/workspace/note'

const favoriteBodySchema = z.object({
  resourceId: z.string().trim().min(1),
  resourceType: z.enum(['file', 'folder', 'note']),
})

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/favorites', {
  PUT: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, favoriteBodySchema)
    return json(await updateFavorite(session.user.id, params.workspaceId, body, true))
  }),
  DELETE: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, favoriteBodySchema)
    return json(await updateFavorite(session.user.id, params.workspaceId, body, false))
  }),
})

function updateFavorite(
  userId: string,
  workspaceId: string,
  input: z.infer<typeof favoriteBodySchema>,
  favorite: boolean,
) {
  if (input.resourceType === 'folder') {
    return updateFolderFavoriteForUser(userId, input.resourceId, favorite, workspaceId)
  }

  if (input.resourceType === 'file') {
    return updateFileFavoriteForUser(userId, input.resourceId, favorite, workspaceId)
  }

  return updateNoteFavoriteForUser(userId, input.resourceId, favorite, workspaceId)
}
