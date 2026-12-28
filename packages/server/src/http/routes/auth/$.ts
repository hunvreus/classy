import { defineEndpoint } from '@/server/http/endpoint'
import { getAuth } from '@/lib/auth'

export const endpoint = defineEndpoint('/api/auth/*', {
  GET: async ({ request }) => getAuth().handler(request),
  POST: async ({ request }) => getAuth().handler(request),
})
