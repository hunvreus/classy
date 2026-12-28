import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { createWorkspaceForUser } from '@/server/workspace/service'
import { listAccessibleWorkspacesForUser } from '@/server/workspace/view'

const createWorkspaceBodySchema = z.object({
  handle: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(120),
})

export const endpoint = defineEndpoint('/api/workspaces', {
  GET: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    return json({ workspaces: await listAccessibleWorkspacesForUser(session.user.id) })
  }),
  POST: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    const { handle, name } = await parseJsonBody(request, createWorkspaceBodySchema)
    return json(await createWorkspaceForUser(session.user.id, name, handle), { status: 201 })
  }),
})
