import { defineEndpoint } from '@/server/http/endpoint'

import { json, withApiHandler } from '@/server/api'
import { readAppHealth } from '@/server/health'

function healthResponse() {
  const health = readAppHealth()
  return json(health.body, {
    headers: {
      'Cache-Control': 'no-store',
    },
    status: health.status,
  })
}

export const endpoint = defineEndpoint('/api/health', {
  GET: withApiHandler(async () => healthResponse()),
  HEAD: withApiHandler(async () => {
    const health = readAppHealth()
    return new Response(null, {
      headers: {
        'Cache-Control': 'no-store',
      },
      status: health.status,
    })
  }),
})
