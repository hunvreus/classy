import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, withApiHandler } from '@/server/api'
import { readAvatarByFilename } from '@/server/avatars/service'

export const endpoint = defineEndpoint('/api/avatars/:file', {
  GET: withApiHandler<ApiParamsContext<{ file: string }>>(async ({ params }) => {
    const avatar = await readAvatarByFilename(params.file)

    return new Response(avatar.file, {
      headers: {
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Content-Type': avatar.contentType,
      },
      status: 200,
    })
  }),
})
