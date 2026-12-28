import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { uploadWorkspaceFilesForUser } from '@/server/uploads/service'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/uploads', {
  POST: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const form = await request.formData()
    const files = form.getAll('files').filter((value): value is File => value instanceof File)
    const destinationFolderId = form.get('destinationFolderId')
    const result = await uploadWorkspaceFilesForUser(session.user.id, {
      workspaceId: params.workspaceId,
      destinationFolderId: typeof destinationFolderId === 'string' && destinationFolderId ? destinationFolderId : null,
      files,
    })
    return json(result)
  }),
})
