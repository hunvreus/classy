import { defineEndpoint } from '@/server/http/endpoint'

import { maskInviteEmail } from '@/lib/invites/email'
import { authMethods, getAuth } from '@/lib/auth'
import { requireSession, type ApiParamsContext, json, withApiHandler } from '@/server/api'
import {
  claimPendingInviteForUser,
  claimedInviteDestination,
  getInviteLandingView,
} from '@/server/invites/service'

export const endpoint = defineEndpoint('/api/invites/:inviteId', {
  GET: withApiHandler<ApiParamsContext<{ inviteId: string }>>(async ({ params, request }) => {
    const session = await getAuth().api.getSession({ headers: request.headers })
    const view = await getInviteLandingView(params.inviteId)
    if (!view) {
      const destinationPath = session?.user.emailVerified
        ? await claimedInviteDestination(params.inviteId, session.user.id)
        : null
      return json(destinationPath ? { status: 'ready', destinationPath } : { status: 'unavailable' })
    }
    if (!session) {
      return json({
        status: 'sign_in',
        methods: authMethods,
        maskedEmail: maskInviteEmail(view.email),
      })
    }

    if (!session.user.emailVerified || session.user.email.toLocaleLowerCase() !== view.email.toLocaleLowerCase()) {
      return json({ status: 'wrong_account' })
    }

    return json({ status: 'confirm', destinationPath: view.destinationPath })
  }),
  POST: withApiHandler<ApiParamsContext<{ inviteId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json(await claimPendingInviteForUser(params.inviteId, session.user.id))
  }),
})
