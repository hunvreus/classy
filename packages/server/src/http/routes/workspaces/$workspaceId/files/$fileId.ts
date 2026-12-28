import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { type ApiParamsContext, json, noContent, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { ApiError } from '@/server/api-error'
import { isAgentRequest, requireAgentContext } from '@/server/agents/service'
import {
  deleteFileForUser,
  moveFileForAgent,
  moveFileForUser,
  permanentlyDeleteFileForUser,
  renameFileForAgent,
  renameFileForUser,
  restoreFileForUser,
} from '@/server/files/service'
import { publishWorkspaceEvent } from '@/server/workspace/events'

const updateFileBodySchema = z.object({
  name: z.string().trim().min(1).optional(),
  parentFolderId: z.string().trim().min(1).nullable().optional(),
  trashed: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0, 'At least one field is required')

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/files/:fileId', {
  PATCH: withApiHandler<ApiParamsContext<{ workspaceId: string; fileId: string }>>(async ({ params, request }) => {
    const body = await parseJsonBody(request, updateFileBodySchema)

    if (isAgentRequest(request)) {
      const context = await requireAgentContext(request)
      if ('trashed' in body) {
        throw new ApiError(403, 'Agents cannot trash or restore files')
      }
      if ('parentFolderId' in body) {
        const file = await moveFileForAgent(context, params.fileId, body.parentFolderId ?? null, params.workspaceId)
        publishWorkspaceEvent({ type: 'entries.invalidate', workspaceId: params.workspaceId })
        return json(file)
      }
      if (body.name) {
        const file = await renameFileForAgent(context, params.fileId, body.name, params.workspaceId)
        publishWorkspaceEvent({ type: 'entries.invalidate', workspaceId: params.workspaceId })
        return json(file)
      }
      throw new ApiError(400, 'Invalid file update')
    }

    const session = await requireSession(request.headers)
    if (body.trashed === true) {
      await deleteFileForUser(session.user.id, params.workspaceId, params.fileId)
      publishWorkspaceEvent({ type: 'entries.invalidate', workspaceId: params.workspaceId })
      return noContent()
    }

    if (body.trashed === false) {
      const file = await restoreFileForUser(session.user.id, params.workspaceId, params.fileId)
      publishWorkspaceEvent({ type: 'entries.invalidate', workspaceId: params.workspaceId })
      return json(file)
    }

    if ('parentFolderId' in body) {
      const file = await moveFileForUser(session.user.id, params.fileId, body.parentFolderId ?? null, params.workspaceId)
      publishWorkspaceEvent({ type: 'entries.invalidate', workspaceId: params.workspaceId })
      return json(file)
    }

    if (body.name) {
      const file = await renameFileForUser(session.user.id, params.fileId, body.name, params.workspaceId)
      publishWorkspaceEvent({ type: 'entries.invalidate', workspaceId: params.workspaceId })
      return json(file)
    }

    throw new ApiError(400, 'Invalid file update')
  }),
  DELETE: withApiHandler<ApiParamsContext<{ workspaceId: string; fileId: string }>>(async ({ params, request }) => {
    if (isAgentRequest(request)) {
      throw new ApiError(403, 'Agents cannot permanently delete files')
    }

    const session = await requireSession(request.headers)
    await permanentlyDeleteFileForUser(session.user.id, params.workspaceId, params.fileId)
    publishWorkspaceEvent({ type: 'entries.invalidate', workspaceId: params.workspaceId })
    return noContent()
  }),
})
