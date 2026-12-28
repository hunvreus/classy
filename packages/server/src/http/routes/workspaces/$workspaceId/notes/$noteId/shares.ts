import { defineEndpoint } from '@/server/http/endpoint'

import { createResourceShareHandlers } from '@/server/http/routes/_shared/-resource-shares'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/notes/:noteId/shares', createResourceShareHandlers(
  'note',
  (params) => params.noteId,
  (params) => params.workspaceId,
))
