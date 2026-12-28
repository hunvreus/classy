import { defineEndpoint } from '@/server/http/endpoint'

import { ApiError, type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { requireAvatarFile, storeAvatarForWorkspace } from '@/server/avatars/service'
import { getWorkspaceSettingsForUser, updateWorkspaceSettingsForUser } from '@/server/workspace/settings'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/avatar', {
  POST: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const settings = await getWorkspaceSettingsForUser(session.user.id, params.workspaceId)
    if (settings.role !== 'owner') {
      throw new ApiError(403, 'Only owners can update workspace profile')
    }

    const formData = await request.formData()
    const url = await storeAvatarForWorkspace(params.workspaceId, requireAvatarFile(formData))
    await updateWorkspaceSettingsForUser(session.user.id, params.workspaceId, { image: url })
    return json({ url })
  }),
})
