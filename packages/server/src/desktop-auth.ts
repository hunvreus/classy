import type { BetterAuthPlugin } from 'better-auth'
import { createAuthEndpoint, createAuthMiddleware, getOAuthState, getSessionFromCtx } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { z } from 'zod'

const proof = z.string().regex(/^[a-f0-9]{64}$/)
export const desktopClient = z.enum(['editor', 'drive'])

async function digest(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

export const desktopAuth = {
  id: 'classy-desktop',
  hooks: {
    after: [{
      matcher: ctx => ctx.path?.startsWith('/callback/') ?? false,
      handler: createAuthMiddleware(async ctx => {
        const state = await getOAuthState()
        const challenge = proof.safeParse(state?.desktopChallenge)
        const client = desktopClient.safeParse(state?.desktopClient)
        if (!challenge.success || !client.success) return
        // Commit a browser page before launching the app. The fragment stays out of HTTP requests.
        const callback = `/auth/desktop#${client.data}/${challenge.data}/`
        const session = ctx.context.newSession
        if (!session) {
          ctx.setHeader('location', callback + 'failed')
          return
        }
        const code = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '')
        await ctx.context.internalAdapter.createVerificationValue({
          identifier: 'desktop:' + await digest(code + challenge.data),
          value: session.session.token,
          expiresAt: new Date(Date.now() + 60_000),
        })
        ctx.setHeader('location', callback + code)
      }),
    }],
  },
  endpoints: {
    desktopExchange: createAuthEndpoint('/desktop/exchange', {
      method: 'POST',
      body: z.object({ code: proof, verifier: proof }),
    }, async ctx => {
      const { code, verifier } = ctx.body
      const key = 'desktop:' + await digest(code + await digest(verifier))
      const adapter = ctx.context.internalAdapter
      const receipt = await adapter.consumeVerificationValue(key)
      const session = receipt && await adapter.findSession(receipt.value)
      if (!session || session.session.expiresAt <= new Date()) throw ctx.error('UNAUTHORIZED')
      const current = await getSessionFromCtx(ctx)
      if (current && current.user.id !== session.user.id) throw ctx.error('FORBIDDEN')
      await setSessionCookie(ctx, session)
      return ctx.json({ ok: true })
    }),
  },
} satisfies BetterAuthPlugin
