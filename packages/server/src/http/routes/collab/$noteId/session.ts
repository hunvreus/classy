import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { toCollabUser } from '@/lib/collab/presence'
import { getCollabSessionData } from '@/server/collab/session'
import { issueCollabToken } from '@/server/collab/token'

export const endpoint = defineEndpoint('/api/collab/:noteId/session', {
  GET: withApiHandler<ApiParamsContext<{ noteId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const sessionUser = session.user as typeof session.user & { handle?: string | null }
    const collab = await getCollabSessionData(session.user.id, params.noteId)

    if (collab.locked) {
      return json({
        locked: true,
        room: collab.room,
        endpoint: collab.endpoint,
        initialState: collab.initialState,
        initialContent: collab.initialContent,
      })
    }

    const token = issueCollabToken({
      userId: session.user.id,
      noteId: collab.noteId,
      room: collab.room,
      access: 'write',
    })

    return json({
      locked: false,
      room: collab.room,
      endpoint: collab.endpoint,
      token,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      initialState: collab.initialState,
      initialContent: collab.initialContent,
      user: toCollabUser({
        id: session.user.id,
        name: session.user.name,
        handle: sessionUser.handle ?? null,
        email: session.user.email ?? null,
        image: session.user.image ?? null,
      }),
    })
  }),
})
