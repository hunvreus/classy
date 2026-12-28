import { defineEndpoint } from '@/server/http/endpoint'

import { createResourceShareHandlers } from '@/server/http/routes/_shared/-resource-shares'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/folders/:folderId/shares', createResourceShareHandlers(
  'folder',
  (params) => params.folderId,
  (params) => params.workspaceId,
))
