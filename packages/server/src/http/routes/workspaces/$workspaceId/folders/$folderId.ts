import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { type ApiParamsContext, json, noContent, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import {
  deleteFolderForUser,
  moveFolderForUser,
  permanentlyDeleteFolderForUser,
  renameFolderForUser,
  restoreFolderForUser,
} from '@/server/workspace/folder'

const updateFolderBodySchema = z.object({
  name: z.string().trim().min(1).optional(),
  parentFolderId: z.string().trim().min(1).nullable().optional(),
  trashed: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0, 'At least one field is required')

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/folders/:folderId', {
  PATCH: withApiHandler<ApiParamsContext<{ workspaceId: string; folderId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, updateFolderBodySchema)

    if (body.trashed === true) {
      await deleteFolderForUser(session.user.id, params.folderId, params.workspaceId)
      publishWorkspaceEvent({
        type: 'entries.invalidate',
        workspaceId: params.workspaceId,
      })
      return noContent()
    }

    if (body.trashed === false) {
      const folder = await restoreFolderForUser(session.user.id, params.folderId, params.workspaceId)
      publishWorkspaceEvent({
        type: 'entries.invalidate',
        workspaceId: params.workspaceId,
      })
      return json(folder)
    }

    if ('parentFolderId' in body) {
      const folder = await moveFolderForUser(session.user.id, params.folderId, body.parentFolderId ?? null, params.workspaceId)
      publishWorkspaceEvent({
        type: 'entry.updated',
        entryType: 'folder',
        entry: folder,
        workspaceId: params.workspaceId,
      })
      return json(folder)
    }

    // The schema requires at least one field, so after trash and move the only valid update left is rename.
    const folder = await renameFolderForUser(session.user.id, params.folderId, body.name!, params.workspaceId)
    publishWorkspaceEvent({
      type: 'entry.updated',
      entryType: 'folder',
      entry: folder,
      workspaceId: params.workspaceId,
    })
    return json(folder)
  }),
  DELETE: withApiHandler<ApiParamsContext<{ workspaceId: string; folderId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    await permanentlyDeleteFolderForUser(session.user.id, params.folderId, params.workspaceId)
    publishWorkspaceEvent({
      type: 'entries.invalidate',
      workspaceId: params.workspaceId,
    })
    return noContent()
  }),
})
