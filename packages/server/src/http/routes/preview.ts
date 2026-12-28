import { defineEndpoint } from '@/server/http/endpoint'

import { ApiError, json, requireSession, withApiHandler } from '@/server/api'
import { getImagePreview, getLinkPreview } from '@/server/preview/service'
import { requirePublicUrl } from '@/server/url'

export const endpoint = defineEndpoint('/api/preview', {
  GET: withApiHandler(async ({ request }) => {
    await requireSession(request.headers)

    const searchParams = new URL(request.url).searchParams
    const url = searchParams.get('url')?.trim()
    const kind = searchParams.get('kind')?.trim() ?? 'link'

    if (!url) {
      throw new ApiError(400, 'Invalid url')
    }

    if (kind !== 'link' && kind !== 'image') {
      throw new ApiError(400, 'Invalid preview kind')
    }

    const publicUrl = await requirePublicUrl(url)
    if (kind === 'image') {
      return json(await getImagePreview(publicUrl))
    }

    return json(await getLinkPreview(publicUrl))
  }),
})
