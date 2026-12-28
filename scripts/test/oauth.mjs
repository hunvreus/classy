import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'

const port = Number(process.argv[2] ?? 3210)
const origin = new URL('http://127.0.0.1:' + port).origin
const providers = {
  google: { host: 'accounts.google.com', start: '/o/oauth2/v2/auth' },
  github: { host: 'github.com', start: '/login/oauth/authorize' },
}

for (const [provider, { host, start }] of Object.entries(providers)) {
  const response = await fetch(origin + '/api/auth/sign-in/social', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ provider, callbackURL: '/', disableRedirect: true }),
    redirect: 'error',
  })
  assert.ok(response.ok, provider + ' sign-in initiation failed')
  const browser = new URL((await response.json()).url)
  const challenge = randomBytes(32).toString('hex')
  const desktop = await fetch(origin + '/api/desktop/sign-in/' + provider + '?client=editor&challenge=' + challenge, { redirect: 'manual' })
  assert.equal(desktop.status, 302)
  const native = new URL(desktop.headers.get('location'))
  for (const target of [browser, native]) {
    assert.equal(target.origin, 'https://' + host)
    assert.equal(target.pathname, start)
    assert.equal(target.searchParams.get('redirect_uri'), origin + '/api/auth/callback/' + provider)
    assert.ok(target.searchParams.has('client_id'))
  }
  assert.equal(browser.searchParams.get('client_id'), native.searchParams.get('client_id'))
  // Contact only the provider's authorization page. Never follow it into a user session.
  const result = await fetch(browser, { redirect: 'manual', signal: AbortSignal.timeout(15000) })
  assert.ok(result.status >= 300 && result.status < 400, provider + ' did not redirect to login')
  const next = new URL(result.headers.get('location'), browser)
  assert.equal(next.origin, browser.origin)
  assert.ok(provider === 'google' ? next.pathname.endsWith('/signin/identifier') || next.pathname.endsWith('/signin/accountchooser')
    : next.pathname === '/login', provider + ' returned ' + next.pathname + ' instead of login. Check the registered callback.')
  console.log(provider, 'reached sign-in with', browser.searchParams.get('redirect_uri'))
}
