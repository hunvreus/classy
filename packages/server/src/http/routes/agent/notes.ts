import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { json, parseJsonBody, withApiHandler } from '@/server/api'
import { createAgentNote } from '@/server/agents/api'
import { requireAgentContext } from '@/server/agents/service'

const createNoteBodySchema = z.object({
  content: z.string().optional(),
  parentFolderId: z.string().trim().min(1).nullable().optional().transform((value) => value ?? null),
})

export const endpoint = defineEndpoint('/api/agent/notes', {
  POST: withApiHandler(async ({ request }) => {
    const context = await requireAgentContext(request)
    const body = await parseJsonBody(request, createNoteBodySchema)
    return json(await createAgentNote(context, body), { status: 201 })
  }),
})
