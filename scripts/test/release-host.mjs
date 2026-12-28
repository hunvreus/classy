import { strict as assert } from 'node:assert'
import test from 'node:test'
import { checkHost } from '../release/check-host.mjs'

test('release requires the same anonymous sign-in response as desktop', async t => {
  const origin = 'https://notes.test'
  const valid = { email: true, google: false, github: false }
  const request = t.mock.method(globalThis, 'fetch', async url => Response.json(url.pathname.endsWith('/session') ? null : valid))
  await checkHost(origin)
  const [url, options] = request.mock.calls[0].arguments
  assert.equal(url.href, origin + '/api/navigation/session')
  assert.equal(request.mock.calls[1].arguments[0].href, origin + '/api/navigation/auth-methods')
  assert.equal(options.redirect, 'manual')
  request.mock.mockImplementationOnce(async () => Response.redirect(origin + '/login', 307))
  await assert.rejects(checkHost(origin), /session.*307/)
  for (const response of [
    Response.redirect(origin + '/login', 307),
    new Response('<html>'),
    Response.json({ ...valid, email: false }),
    Response.json({ email: true }),
    Response.json({ ...valid, extra: 'a'.repeat(4096) }),
  ]) {
    request.mock.mockImplementationOnce(async () => Response.json(null))
    request.mock.mockImplementationOnce(async () => response)
    await assert.rejects(checkHost(origin))
  }
})
