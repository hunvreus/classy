import { firefox } from 'playwright-core'
import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { sqliteBuild } from '../dev/sqlite-options.mjs'
import { checkDesktopSignIn } from './desktop-sign-in.mjs'

async function checkFormWidth(form, desktop, phone) {
  const page = form.page()
  const viewport = page.viewportSize()
  assert.equal(await form.evaluate(el => el.clientWidth), desktop)
  await page.setViewportSize({ width: 320, height: 640 })
  assert.equal(await form.evaluate(el => el.clientWidth), phone)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize(viewport)
}

export async function checkDeployment({ entry, env, landing, setup, verify }) {
  if (entry) process.env.CLASSY_DEPLOYMENT = entry
  else delete process.env.CLASSY_DEPLOYMENT
  mkdirSync('.tmp', { recursive: true })
  const root = mkdtempSync('.tmp/test-host-')
  const config = sqliteBuild(false)
  config.alias['@/server/email/service'] = './scripts/test/email.ts'
  config.alias.dotenv = './scripts/dev/local-env.ts'
  config.outfile = root + '/server.mjs'
  await build(config)
  const codes = new Map()
  const mail = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    const { email, otp } = JSON.parse(body)
    if (email) codes.set(email, otp)
    res.end()
  })
  mail.listen(0, '127.0.0.1')
  await once(mail, 'listening')
  const origin = 'http://127.0.0.1:18835'
  const secret = () => randomBytes(32).toString('hex')
  const child = spawn(process.execPath, ['--import', './scripts/test/social-provider.mjs', config.outfile], {
    stdio: 'inherit',
    env: {
      TEST_MAIL_PORT: String(mail.address().port),
      PORT: '18835',
      COLLAB_WS_PORT: '18836',
      CLASSY_VOLUME: root,
      ...env,
      EMAIL_PROVIDER: 'resend',
      EMAIL_FROM: 'dev@classy.test',
      RESEND_API_KEY: 'mock',
      GITHUB_CLIENT_ID: 'test',
      GITHUB_CLIENT_SECRET: 'test',
      GOOGLE_CLIENT_ID: 'google-test',
      GOOGLE_CLIENT_SECRET: 'test',
      BETTER_AUTH_SECRET: secret(),
      BETTER_AUTH_URL: origin,
      COLLAB_TOKEN_SECRET: secret(),
      COLLAB_INTERNAL_SECRET: secret(),
    },
  })
  const browser = await firefox.launch()

  try {
    for (let i = 0; i < 100; i++) {
      if ((await fetch(origin + '/api/health').catch(() => null))?.ok) break
      await sleep(100)
    }
    const page = await browser.newPage({ baseURL: origin, serviceWorkers: 'block' })
    page.setDefaultTimeout(9000)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const navigation = []
    page.on('request', request => {
      const path = new URL(request.url()).pathname
      if (path.startsWith('/api/navigation/')) navigation.push(path)
    })
    await page.goto(landing)
    await button('Continue with email').waitFor()
    assert.deepEqual(navigation, ['/api/navigation/start'])
    await checkFormWidth(page.locator('[data-sign-in-form]'), 280, 272)
    assert.equal(new URL(page.url()).searchParams.get('redirect'), landing)
    await page.route('**/api/auth/sign-in/social', async (route) => {
      assert.equal(route.request().postDataJSON().callbackURL, landing)
      await route.fulfill({ json: { redirect: false } })
    })
    const social = page.waitForResponse('**/api/auth/sign-in/social')
    await button('Sign in with GitHub').click()
    await social
    await page.reload()
    const email = 'owner@classy.test'
    await page.locator('input[type=email]').fill(email)
    await button('Continue with email').click()
    await page.locator('input[autocomplete=one-time-code]').waitFor()
    await checkFormWidth(page.locator('[data-sign-in-form] form'), 280, 272)
    await page.keyboard.type(codes.get(email))
    await page.keyboard.press('Enter')
    await page.getByText('Confirm your details', { exact: true }).waitFor()
    await checkFormWidth(page.locator('form[aria-labelledby="setup-title"]'), 384, 288)
    await page.getByLabel('Name', { exact: true }).fill('Owner')
    await setup(page)
    await button('Done').click()
    await button('New note').waitFor()
    const workspaces = async () => (await (await page.request.get('/api/workspaces')).json()).workspaces
    const ws = (await workspaces())[0]
    await verify({ browser, origin, page, button, ws, root, codes })
    await checkDesktopSignIn(browser, origin)
  } finally {
    await browser.close()
    mail.close()
    child.kill('SIGTERM')
    await once(child, 'exit')
    rmSync(root, { recursive: true, force: true })
  }
}
