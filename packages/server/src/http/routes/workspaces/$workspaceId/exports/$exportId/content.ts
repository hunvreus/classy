import { defineEndpoint } from '@/server/http/endpoint'
import { Readable } from 'node:stream'

import { type ApiParamsContext, requireSession, withApiHandler } from '@/server/api'
import { exportContentDisposition, readExportContentForUser } from '@/server/exports/service'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/exports/:exportId/content', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string; exportId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const result = await readExportContentForUser(session.user.id, params.workspaceId, params.exportId)
    return new Response(Readable.toWeb(result.stream) as ReadableStream<Uint8Array>, {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Disposition': exportContentDisposition(result.fileName),
        'Content-Type': result.contentType,
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }),
})
