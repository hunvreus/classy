import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { type ApiParamsContext, json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { createExportForUser, listWorkspaceExportsForUser } from '@/server/exports/service'

const createExportBodySchema = z.object({
  format: z.union([z.literal('markdown'), z.literal('html')]).optional(),
  includeFiles: z.boolean().optional(),
  resourceId: z.string().nullable().optional(),
  scope: z.union([z.literal('workspace'), z.literal('folder'), z.literal('note')]),
})

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/exports', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json({
      exports: await listWorkspaceExportsForUser(session.user.id, params.workspaceId),
    })
  }),
  POST: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, createExportBodySchema)
    const row = await createExportForUser(session.user.id, {
      workspaceId: params.workspaceId,
      scope: body.scope,
      resourceId: body.resourceId ?? null,
      format: body.format,
      includeFiles: body.includeFiles,
    })
    return json(row, { status: 202 })
  }),
})
