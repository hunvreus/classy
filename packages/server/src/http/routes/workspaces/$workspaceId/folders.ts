import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { type ApiParamsContext, json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import { createFolderForUser } from '@/server/workspace/folder'

const createFolderBodySchema = z.object({
  parentFolderId: z.string().trim().min(1).nullable().optional().transform((value) => value ?? null),
})

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/folders', {
  POST: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const { parentFolderId } = await parseJsonBody(request, createFolderBodySchema)
    const folder = await createFolderForUser(session.user.id, parentFolderId, params.workspaceId)

    publishWorkspaceEvent({
      type: 'entry.created',
      entryType: 'folder',
      entry: folder,
      workspaceId: params.workspaceId,
    })
    return json(folder, { status: 201 })
  }),
})
