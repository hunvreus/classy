import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { json, parseJsonBody, withApiHandler } from '@/server/api'
import { createAgentFolder } from '@/server/agents/api'
import { requireAgentContext } from '@/server/agents/service'

const createFolderBodySchema = z.object({
  parentFolderId: z.string().trim().min(1).nullable().optional().transform((value) => value ?? null),
})

export const endpoint = defineEndpoint('/api/agent/folders', {
  POST: withApiHandler(async ({ request }) => {
    const context = await requireAgentContext(request)
    const body = await parseJsonBody(request, createFolderBodySchema)
    return json(await createAgentFolder(context, body), { status: 201 })
  }),
})
