import { writeSync } from 'node:fs'
import { generateKeyPairSync, sign } from 'node:crypto'

// Only the disposable provider owns this signing key.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jsonPart = value => Buffer.from(JSON.stringify(value)).toString('base64url')

function googleToken() {
  const now = Math.floor(Date.now() / 1000)
  const claims = {
    iss: 'https://accounts.google.com', aud: 'google-test', sub: '42', iat: now, exp: now + 60,
    name: 'Google user', email: 'google@classy.test', email_verified: true,
  }
  const input = jsonPart({ alg: 'RS256', kid: 'fixture' }) + '.' + jsonPart(claims)
  return input + '.' + sign('sha256', Buffer.from(input), privateKey).toString('base64url')
}

// Only disposable test servers load this module. Keep provider requests on this machine.
const localFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.hostname === '127.0.0.1') return localFetch(input, init)
  const email = 'provider@classy.test'
  switch (url.origin + url.pathname) {
    case 'https://oauth2.googleapis.com/token':
      return Response.json({ access_token: 'fixture', token_type: 'Bearer', id_token: googleToken() })
    case 'https://www.googleapis.com/oauth2/v3/certs':
      return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'RS256' }] })
    case 'https://api.resend.com/emails': {
      const request = new Request(input, init)
      const message = await request.json()
      if (request.headers.get('authorization') !== 'Bearer re_test' ||
          message.from !== 'sender@classy.test' || ![message.to].flat().includes('local@classy.test')) {
        throw new Error('Unexpected Resend configuration')
      }
      const code = message.subject.match(/code is (\d{6})/)?.[1]
      if (!code || !message.html.includes(code) || !message.text.includes(code)) throw new Error('Invalid sign-in email')
      writeSync(3, code)
      return Response.json({ id: 'fixture' })
    }
    case 'https://github.com/login/oauth/access_token':
      return Response.json({ access_token: 'fixture', token_type: 'bearer', scope: 'user:email' })
    case 'https://api.github.com/user':
      return Response.json({ id: 21, login: 'fixture', name: 'Test user', email })
    case 'https://api.github.com/user/emails':
      return Response.json([{ email, primary: true, verified: true }])
    default:
      throw new Error('Unexpected external request to ' + url.hostname)
  }
}
