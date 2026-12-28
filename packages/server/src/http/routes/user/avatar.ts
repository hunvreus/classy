import { defineEndpoint } from '@/server/http/endpoint'

import { json, requireSession, withApiHandler } from '@/server/api'
import { requireAvatarFile, storeAvatarForUser } from '@/server/avatars/service'

export const endpoint = defineEndpoint('/api/user/avatar', {
  POST: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    const formData = await request.formData()
    const url = await storeAvatarForUser(session.user.id, requireAvatarFile(formData))
    return json({ url })
  }),
})
