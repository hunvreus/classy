import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { createImportForUser, listWorkspaceImportsForUser } from '@/server/imports/service'
import { requireWorkspaceMembership } from '@/server/workspace/permissions'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/imports', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json({
      imports: await listWorkspaceImportsForUser(session.user.id, params.workspaceId),
    })
  }),
  POST: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    await requireWorkspaceMembership(session.user.id, params.workspaceId)
    const form = await request.formData()
    const source = form.get('source')
    const files = form.getAll('files').filter((value): value is File => value instanceof File)
    if (source !== 'markdown' && source !== 'obsidian') {
      return json({ error: 'Unsupported import source' }, { status: 400 })
    }
    if (files.length === 0) {
      return json({ error: 'Import zip is required' }, { status: 400 })
    }
    const destinationFolderId = form.get('destinationFolderId')
    const row = await createImportForUser(session.user.id, {
      workspaceId: params.workspaceId,
      source,
      files,
      destinationFolderId: typeof destinationFolderId === 'string' && destinationFolderId ? destinationFolderId : null,
      includeAttachments: form.get('includeAttachments') !== 'false',
      rewriteLinks: form.get('rewriteLinks') !== 'false',
    })
    return json(row, { status: 202 })
  }),
})
