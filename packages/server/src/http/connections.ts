import { oauthProviderAuthServerMetadata } from '@better-auth/oauth-provider'
import { Hono } from 'hono'
import { agentInstructions, apiCatalog } from '@/server/agents/discovery'
import { renderConsent } from '@/server/agents/consent'
import { getAuth } from '@/lib/auth'
import { consentDetails, decideConsent, hostedMcp, mcpResource } from '@/server/agents/oauth'
import { handleApiError, requireSession } from '@/server/api'

export function connections() {
  const app = new Hono()
  app.onError((error, c) => handleApiError(error, { request: c.req.raw }))
  app.get('/llms.txt', (c) => c.text(agentInstructions(false)))
  app.get('/llms-full.txt', (c) => c.text(agentInstructions(true)))
  app.get('/.well-known/api-catalog', (c) => c.body(JSON.stringify(apiCatalog()), 200, {
    'Content-Type': 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
  }))
  app.get('/.well-known/oauth-authorization-server/api/auth', (c) =>
    oauthProviderAuthServerMetadata(getAuth())(c.req.raw),
  )
  app.get('/.well-known/oauth-protected-resource/api/mcp', (c) =>
    c.json({
      resource: mcpResource(),
      authorization_servers: [new URL('/api/auth', mcpResource()).href],
      scopes_supported: ['classy', 'offline_access'],
    }),
  )
  app.post('/api/mcp', async (c) => {
    const result = await hostedMcp(c.req.raw)
    if (result) return result
    const metadata = new URL('/.well-known/oauth-protected-resource/api/mcp', mcpResource())
    c.header('WWW-Authenticate', 'Bearer resource_metadata="' + metadata.href + '", scope="classy"')
    return c.json({ error: 'Authorization required' }, 401)
  })
  app.get('/api/mcp', (c) => c.body(null, 405, { Allow: 'POST' }))
  app.get('/api/connections/login', (c) => {
    const params = new URL(c.req.url).searchParams
    for (const key of ['exp', 'sig', 'prompt']) params.delete(key)
    return c.redirect('/login?redirect=' + encodeURIComponent('/api/auth/oauth2/authorize?' + params))
  })
  app.get('/api/connections/consent', async (c) => {
    const { user } = await requireSession(c.req.raw.headers)
    const query = new URL(c.req.url).search.slice(1)
    const details = await consentDetails(query, user.id)
    c.header(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'; style-src 'unsafe-inline'; base-uri 'none'",
    )
    c.header('Referrer-Policy', 'no-referrer')
    return c.html(renderConsent(details, user.email, query))
  })
  app.post('/api/connections/consent', async (c) => {
    const { user } = await requireSession(c.req.raw.headers)
    const data = await c.req.formData()
    const url = await decideConsent(user.id, c.req.raw.headers, {
      query: String(data.get('query')),
      duration:String(data.get('duration')??'never'),
      accept: data.get('accept') === 'yes',
      access: data.get('access') === 'edit' ? 'edit' : 'view',
      selectedWorkspaces: data.has('all') ? null : data.getAll('workspace').map(String),
    })
    return c.redirect(url, 303)
  })
  return app
}
