import { desktopClient } from '@/server/desktop-auth'
import { getAuth, authMethods } from '@/lib/auth'
import { defineEndpoint } from '../endpoint'

export const endpoint = defineEndpoint('/api/desktop/sign-in/:provider', {
  GET: async ({ request, params: { provider } }) => {
    const params = new URL(request.url).searchParams
    const client = desktopClient.safeParse(params.get('client'))
    const challenge = params.get('challenge')
    if ((provider !== 'google' && provider !== 'github') || !authMethods[provider] ||
        !client.success || !challenge || !/^[a-f0-9]{64}$/.test(challenge)) return new Response(null, { status: 400 })
    const response = await getAuth().api.signInSocial({
      body: { provider, callbackURL: '/', additionalData: { desktopChallenge: challenge, desktopClient: client.data } },
      asResponse: true,
    })
    if (!response.headers.has('location')) return new Response(null, { status: 502 })
    return new Response(null, { status: 302, headers: response.headers })
  },
})
