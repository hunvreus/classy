import { contentDisposition } from '@/server/files/disposition'
import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { ApiError } from '@/server/api-error'
import { isAgentRequest, requireAgentContext } from '@/server/agents/service'
import {
  readFileContentForAgent,
  readFileContentForUser,
  uploadReservedFile,
  uploadReservedFileForAgent,
} from '@/server/files/service'
import { publishWorkspaceEvent } from '@/server/workspace/events'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/files/:fileId/content', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string; fileId: string }>>(async ({ params, request }) => {
    const result = isAgentRequest(request)
      ? await readFileContentForAgent(await requireAgentContext(request), params.workspaceId, params.fileId)
      : await readFileContentForUser(
        (await requireSession(request.headers)).user.id, params.workspaceId, params.fileId,
        new URL(request.url).searchParams.get('trash') === '1', request.headers.get('If-None-Match'),
      )

    return new Response(result.stream, {
      status: result.stream === null ? 304 : 200,
      headers: {
        'Cache-Control': 'private, no-cache',
        ...('etag' in result && { ETag: result.etag }),
        'Content-Disposition': contentDisposition(result.fileName, result.contentType),
        ...securityHeaders(result.contentType),
        'Content-Type': result.contentType,
      },
    })
  }),
  POST: withApiHandler<ApiParamsContext<{ workspaceId: string; fileId: string }>>(async ({ params, request }) => {
    const agentContext = isAgentRequest(request) ? await requireAgentContext(request) : null
    const userId = agentContext ? null : (await requireSession(request.headers)).user.id

    if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('multipart/form-data')) {
      throw new ApiError(400, 'Expected a file upload')
    }
    const formData = await request.formData()
    const value = formData.get('file')

    if (!(value instanceof File)) {
      throw new ApiError(400, 'File is required')
    }

    const file = agentContext
      ? await uploadReservedFileForAgent(agentContext, params.workspaceId, params.fileId, value)
      : await uploadReservedFile(requireUserId(userId), params.workspaceId, params.fileId, value)
    publishWorkspaceEvent({ type: 'entries.invalidate', workspaceId: params.workspaceId })
    return json(file)
  }),
})

function requireUserId(userId: string | null): string {
  if (!userId) {
    throw new ApiError(401, 'Unauthorized')
  }
  return userId
}

function securityHeaders(contentType: string) {
  return {
    ...(contentType === 'image/svg+xml'
      ? { 'Content-Security-Policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'" }
      : {}),
    'X-Content-Type-Options': 'nosniff',
  }
}
