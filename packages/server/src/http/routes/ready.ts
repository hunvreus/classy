import { defineEndpoint } from '@/server/http/endpoint'

import { ApiError, json, withApiHandler } from '@/server/api'
import { readAppReadiness } from '@/server/health'

function assertReadinessAccess(request: Request) {
  const token = process.env.READINESS_TOKEN
  if (!token) {
    return
  }

  if (request.headers.get('X-Readiness-Token') !== token) {
    throw new ApiError(401, 'Unauthorized')
  }
}

async function readinessResponse(request: Request) {
  assertReadinessAccess(request)
  const readiness = await readAppReadiness()
  return json(readiness.body, {
    headers: {
      'Cache-Control': 'no-store',
    },
    status: readiness.status,
  })
}

export const endpoint = defineEndpoint('/api/ready', {
  GET: withApiHandler(async ({ request }) => readinessResponse(request)),
  HEAD: withApiHandler(async ({ request }) => {
    assertReadinessAccess(request)
    const readiness = await readAppReadiness()
    return new Response(null, {
      headers: {
        'Cache-Control': 'no-store',
      },
      status: readiness.status,
    })
  }),
})
