import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { build } from 'esbuild'
import { sqliteBuild } from '../dev/sqlite-options.mjs'
import { verifyLocalWatch } from './watch-local.mjs'

const port = 18816
const origin = 'http://127.0.0.1:' + port
mkdirSync('.tmp', { recursive: true })
const cwd = mkdtempSync(resolve('.tmp/local-test-'))
let cookie = ''

async function request(path, data) {
  const response = await fetch(origin + '/api/' + path, {
    method: data ? 'POST' : 'GET',
    headers: { cookie, origin, 'content-type': 'application/json' },
    body: JSON.stringify(data),
  })
  assert.ok(response.ok, path + ' returned ' + response.status)
  return response
}

function cookies(response) {
  return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
}

async function verifyProviders() {
  assert.deepEqual(await (await request('navigation/auth-methods')).json(), { google: true, github: true, email: true })
  const verifier = randomBytes(32).toString('hex')
  const challenge = createHash('sha256').update(verifier).digest('hex')
  for (const client of ['other', 'preview']) {
    const invalid = await fetch(origin + '/api/desktop/sign-in/github?client=' + client + '&challenge=' + challenge, { redirect: 'manual' })
    assert.equal(invalid.status, 400)
  }
  for (const [provider, client, denied] of [
    ['google', 'editor'], ['github', 'editor'], ['github', 'drive'], ['google', 'drive'],
    ['google', 'editor', true], ['github', 'drive', true],
  ]) {
    const launch = await fetch(origin + '/api/desktop/sign-in/' + provider + '?client=' + client + '&challenge=' + challenge, { redirect: 'manual' })
    assert.equal(launch.status, 302)
    const redirect = new URL(launch.headers.get('location'))
    assert.equal(redirect.hostname, provider === 'google' ? 'accounts.google.com' : 'github.com')
    assert.equal(redirect.searchParams.get('client_id'), provider + '-test')
    const callback = origin + '/api/auth/callback/' + provider
    assert.equal(redirect.searchParams.get('redirect_uri'), callback)
    const outcome = denied ? 'error=access_denied' : 'code=local'
    const result = await fetch(callback + '?' + outcome + '&state=' + encodeURIComponent(redirect.searchParams.get('state')), {
      headers: { cookie: cookies(launch) }, redirect: 'manual',
    })
    const resume = new URL(result.headers.get('location'), origin)
    assert.equal(resume.origin, origin, 'Desktop sign-in must commit a browser page before opening the app')
    assert.equal(resume.pathname, '/auth/desktop')
    assert.equal(resume.search, '')
    const [target, proof, code, ...extra] = resume.hash.slice(1).split('/')
    assert.deepEqual([target, proof, ...extra], [client, challenge])
    if (denied) {
      assert.equal(code, 'failed')
      continue
    }
    assert.match(code, /^[0-9a-f]{64}$/)
    const exchange = proof => fetch(origin + '/api/auth/desktop/exchange', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ code, verifier: proof }),
    })
    assert.equal((await exchange('0'.repeat(64))).status, 401)
    const accepted = await exchange(verifier)
    assert.equal(accepted.status, 200)
    assert.equal((await exchange(verifier)).status, 401)
    const session = await fetch(origin + '/api/navigation/session', { headers: { cookie: cookies(accepted) } })
    assert.equal((await session.json()).user.email, provider === 'google' ? 'google@classy.test' : 'provider@classy.test')
  }
  console.log('Google and GitHub redirects, desktop exchange and replay checks passed')
}

async function run(check) {
  const child = spawn(process.execPath, ['--import', resolve('scripts/test/social-provider.mjs'), join(cwd, 'local.mjs'), String(port)], {
    cwd, stdio: ['inherit', 'inherit', 'inherit', 'pipe'], env: { PATH: process.env.PATH, HOME: cwd, HOST: 'bad-host.invalid', CLASSY_VOLUME: 'wrong-volume' },
  })
  const exited = once(child, 'exit')
  try {
    for (let n = 0; n < 150; n++) {
      assert.equal(child.exitCode, null)
      if ((await fetch(origin + '/api/ready').catch(() => null))?.ok) return await check(child)
      await wait(100)
    }
    throw new Error('Local launcher did not become ready')
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGTERM')
    const timeout = setTimeout(() => child.kill('SIGTERM'), 10_000)
    try {
      const [code, signal] = await exited
      assert.equal(code, 0, signal ?? 'Unexpected local shutdown')
    } finally {
      clearTimeout(timeout)
    }
  }
}

try {
  await build({
    ...sqliteBuild(true),
    outfile: join(cwd, 'local.mjs'),
    // The server must wake an idle runner immediately on shutdown.
    define: { 'process.env.WORKER_IDLE_DELAY_MS': '60000' },
  })
  mkdirSync(join(cwd, '.output'))
  symlinkSync(resolve('packages'), join(cwd, 'packages'), 'dir')
  mkdirSync(join(cwd,'.output/public'))
  const index=join(cwd,'.output/public/index.html')
  writeFileSync(index,'<div id="root"></div><script src="/before.js"></script>')
  writeFileSync(join(cwd, '.env'), 'GITHUB_CLIENT_ID=github-test\nGITHUB_CLIENT_SECRET=fixture\nGOOGLE_CLIENT_ID=override\nEMAIL_PROVIDER=resend\nEMAIL_FROM=sender@classy.test\nRESEND_API_KEY=re_test\n')
  writeFileSync(join(cwd, '.env.local'), 'READINESS_TOKEN=must-be-ignored\nGOOGLE_CLIENT_ID=google-test\nGOOGLE_CLIENT_SECRET=fixture\n')
  let workspace
  await run(async child => {
    const deepLink=()=>fetch(origin+'/settings/connections',{headers:{accept:'text/html'}})
    assert.match(await (await deepLink()).text(),/before.js/)
    writeFileSync(index,'<div id="root"></div><script src="/after.js"></script>')
    for(const response of [await deepLink(),await fetch(origin+'/settings/account',{headers:{accept:'text/html'}}),await fetch(origin+'/')]){
      assert.equal(response.headers.get('cache-control'),'no-store')
      assert.match(await response.text(),/after.js/)
    }
    await verifyProviders()
    const email = 'local@classy.test'
    const delivery = once(child.stdio[3], 'data', { signal: AbortSignal.timeout(10000) })
    await request('auth/email-otp/send-verification-otp', { email, type: 'sign-in' })
    const otp = (await delivery)[0].toString()
    assert.match(otp, /^\d{6}$/)
    assert.equal(statSync(join(cwd, '.data/local/secret')).mode & 0o077, 0)
    assert.equal(existsSync(join(cwd, 'wrong-volume')), false)
    const response = await request('auth/sign-in/email-otp', { email, otp })
    cookie = cookies(response)
    workspace = (await (await request('workspaces')).json()).workspaces[0].id
    assert.ok(workspace)
    const events = await request('events?workspaceId=' + workspace)
    assert.match(events.headers.get('content-type'), /text\/event-stream/)
    // Leave this connection open across shutdown to exercise browser reconnects.
  })
  writeFileSync(join(cwd, '.env.local'), 'RESEND_API_KEY=\n')
  await run(async () => {
    const methods = await (await request('navigation/auth-methods')).json()
    assert.deepEqual(methods, { email: false, google: false, github: true })
    assert.equal((await (await request('workspaces')).json()).workspaces[0].id, workspace)
  })
  console.log('Mocked Resend sign-in, isolated settings and signed-in restart passed')
  await verifyLocalWatch(join(cwd, 'watch'), port)
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
