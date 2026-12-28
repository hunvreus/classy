import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'

export async function verifyHostedMcp({ origin, workspace, a: cookie, req }) {
  const resource = origin + '/api/mcp'
  const headers = { origin, cookie, Accept: 'text/html' }
  const redirect = 'https://client.example.test/callback'
  const metadata = await fetch(origin + '/.well-known/oauth-authorization-server/api/auth').then((r) =>
    r.json(),
  )
  assert.equal(metadata.authorization_endpoint, origin + '/api/auth/oauth2/authorize')
  const register = await fetch(metadata.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Classy test',
      redirect_uris: [redirect],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: 'classy offline_access',
    }),
  })
  const client = await register.json()
  assert.ok(client.client_id, client.error_description)
  const verifier = randomBytes(48).toString('base64url')
  const query = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: redirect,
    response_type: 'code',
    resource,
    scope: 'classy offline_access',
    state: randomBytes(20).toString('hex'),
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  })
  const anonymous = await fetch(metadata.authorization_endpoint + '?' + query, {
    headers:{Accept:'text/html'}, redirect:'manual'
  })
  const login = new URL(anonymous.headers.get('location') ?? (await anonymous.json()).url,origin)
  assert.equal(login.pathname,'/api/connections/login')
  const signIn = await fetch(login,{redirect:'manual'})
  const destination = new URL(signIn.headers.get('location'),origin)
  assert.equal(destination.pathname,'/login')
  const resume = new URL(destination.searchParams.get('redirect'),origin)
  assert.equal(resume.origin, origin)
  assert.equal(resume.pathname,'/api/auth/oauth2/authorize')
  const start = await fetch(resume, { headers, redirect: 'manual' })
  const consent = new URL(start.headers.get('location') ?? (await start.json()).url, origin)
  assert.equal(
    consent.pathname,
    '/api/connections/consent',
    consent.searchParams.get('error_description') ?? 'missing consent',
  )
  const page = await fetch(consent, { headers })
  assert.equal(page.status, 200)
  const form=await page.text()
  for(const duration of ['never','7','30','90','365'])assert.ok(form.includes('value="'+duration+'"'))
  const granted = await fetch(origin + consent.pathname, {
    method: 'POST',
    headers,
    redirect: 'manual',
    body: new URLSearchParams({ query: consent.search.slice(1), accept: 'yes', access: 'view', duration: '7', workspace }),
  })
  assert.equal(granted.status, 303)
  const callback = new URL(granted.headers.get('location'))
  assert.equal(callback.searchParams.get('state'), query.get('state'))
  const tokens = await fetch(metadata.token_endpoint, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: redirect,
      grant_type: 'authorization_code',
      code: callback.searchParams.get('code'),
      code_verifier: verifier,
      resource,
    }),
  }).then((r) => r.json())
  assert.ok(tokens.access_token, tokens.error_description)
  const call = (name, args = {}) =>
    fetch(resource, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + tokens.access_token,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    })
  const me = await call('classy_me')
  assert.equal(me.status, 200)
  const result = (await me.json()).result
  assert.equal(JSON.parse(result.content[0].text).agent.workspaceId, workspace)
  const invoke = async (name, args) => (await (await call(name, args)).json()).result
  const denied = await invoke('classy_create', { content: 'denied' })
  assert.equal(denied.isError, true)
  assert.match(denied.content[0].text, /HTTP 40[34]/)
  const { agents } = await req(cookie, 'user/agents')
  const app = agents.find((row) => row.oauthClientId === client.client_id)
  assert.ok(Math.abs(Date.parse(app.expiresAt)-Date.now()-7*86400000)<60000)
  await req(cookie, 'user/agents', { agentId: app.id, access: 'edit', selectedWorkspaces: [workspace] }, 'PATCH')
  const created = await invoke('classy_create', { content: 'Review this change' })
  assert.ok(!created.isError, created.content[0].text)
  const { note, mutationBase } = JSON.parse(created.content[0].text)
  const edit = { note: note.id, baseToken: mutationBase.token, oldText: 'Review', newText: 'Ship' }
  const applied = await invoke('classy_replace', edit)
  assert.ok(!applied.isError, applied.content[0].text)
  const stale = await invoke('classy_replace', edit)
  assert.equal(stale.isError, true)
  assert.match(stale.content[0].text, /Conflict.*stale_base/)
  const missing = await invoke('classy_replace', {
    ...edit,
    baseToken: JSON.parse(applied.content[0].text).snapshot.mutationBase.token,
  })
  assert.equal(missing.isError, true)
  assert.match(missing.content[0].text, /HTTP 404.*anchor_not_found.*Anchor not found/)
  await req(cookie, 'user/agents', { agentId: app.id }, 'DELETE')
  assert.equal((await call('classy_me')).status, 401)
  console.log('Hosted MCP passed OAuth, PKCE, consent, read-only and disconnect checks')
}
