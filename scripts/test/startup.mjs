import assert from 'node:assert/strict'
import { firefox } from 'playwright-core'
import { verifyNoteSwitch } from './note-switch.mjs'
import { signedInPage } from './offline.mjs'

// Cap work on a cold page. Wall time varies too much across CI hosts to gate.
const budgets = {
  login: { bytes: 535_000, scripts: 6 },
  onboarding: { bytes: 770_000, scripts: 14 },
  public: { bytes: 535_000, scripts: 6 },
  editor: { bytes: 2_225_000, scripts: 45 },
  home: { bytes: 2_225_000, scripts: 45 },
}

async function sample(browser, origin, { name, cookie, path, selector, text, redirect }) {
  // Closing a sample triggers offline installation on pagehide. Avoid fetching
  // every asset in the background while the next cold visit is being timed.
  const options = { serviceWorkers: 'block' }
  const page = cookie
    ? await signedInPage(browser, origin, cookie, options)
    : await browser.newPage({ ...options, baseURL: origin })
  const requests = []
  const errors = []
  page.on('request', request => requests.push(new URL(request.url()).pathname))
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.addInitScript(({ selector, text }) => {
      // Require the same usable control or content through a paint opportunity.
      let previous
      function check() {
        const el = document.querySelector(selector)
        const ready = el?.getClientRects().length && (!text || el.textContent.includes(text))
        if (ready && previous === el) return performance.mark('startup-ready')
        previous = ready ? el : undefined
        requestAnimationFrame(check)
      }
      requestAnimationFrame(check)
    }, { selector, text })
    await page.goto(path, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => performance.getEntriesByName('startup-ready').length, undefined, { timeout: 15000 })
    const result = await page.evaluate(() => {
      const ready = performance.getEntriesByName('startup-ready')[0].startTime
      const resources = performance.getEntriesByType('resource')
        .filter(r => r.responseEnd <= ready)
        .map(r => [new URL(r.name).pathname, r.startTime, r.responseEnd, r.decodedBodySize])
      return { ready, ttfb: performance.getEntriesByType('navigation')[0].responseStart, resources }
    })
    if (process.env.CLASSY_STARTUP_TRACE) console.log(JSON.stringify({ name, ...result }))
    assert.deepEqual(errors, [])
    assert.equal(requests.filter(path => path === '/api/navigation/start').length, 1, 'Expected one session check')
    if (redirect) assert.equal(new URL(page.url()).searchParams.get('redirect'), redirect)
    if (cookie) {
      const redundant = /^\/api\/(user$|navigation\/(default$|workspaces\/))/
      assert.deepEqual(requests.filter(path => redundant.test(path)), [], name + ' repeated a startup lookup')
    }
    if (name !== 'editor' && name !== 'home') {
      const workspace = /^\/api\/(collab|workspaces|navigation\/landing)(\/|$)/
      const code = /^\/assets\/(workspace-layout|note-content)-/
      assert.deepEqual(requests.filter(path => workspace.test(path) || code.test(path)), [], name + ' loaded the workspace')
    }
    const scripts = result.resources.filter(([path]) => path.endsWith('.js'))
    const js = scripts.reduce((sum, r) => sum + r[3], 0)
    assert.ok(js, 'Expected a cold JavaScript load')
    return { ready: result.ready, js, scripts: scripts.length }
  } finally {
    await page.context().close()
  }
}

function summary(samples) {
  const sorted = samples.map(s => s.ready).sort((a, b) => a - b)
  const percentile = p => Math.round(sorted[Math.ceil(p * sorted.length) - 1])
  return {
    runs: samples.length,
    p50: percentile(0.5), p75: percentile(0.75), p95: percentile(0.95),
    maxJSBytes: Math.max(...samples.map(s => s.js)),
    maxScripts: Math.max(...samples.map(s => s.scripts)),
  }
}

async function verifyEditor(browser, { origin, owner, path, name, other, text, until, head }) {
  const page = await signedInPage(browser, origin, owner, { serviceWorkers: 'block' })
  page.setDefaultTimeout(10000)
  const list = Promise.withResolvers()
  const session = Promise.withResolvers()
  const properties = Promise.withResolvers()
  let fail = true
  try {
    await page.route('**/api/workspaces', async route => {
      await list.promise
      if (fail) await route.fulfill({ status: 503, json: { error: 'unavailable' } })
      else await route.continue()
    })
    await page.route('**/api/collab/*/session', async route => {
      await session.promise
      await route.continue()
    })
    await page.route('**/assets/property-table-*.js', async route => {
      await properties.promise
      await route.continue()
    })
    await page.goto(path)
    const editor = page.locator('.cm-content').filter({ hasText: text })
    await editor.waitFor()
    assert.equal(await editor.getAttribute('contenteditable'), 'false')
    session.resolve()
    const editable = page.locator('.cm-content[contenteditable=true]')
    await editable.waitFor()
    await editable.locator('.cm-line').nth(2).click()
    await page.keyboard.press('End')
    await page.keyboard.insertText('First edit')
    await page.getByRole('button', { name, exact: true }).click()
    const menu = page.getByRole('menu')
    await menu.getByRole('status').waitFor()
    list.resolve()
    const retry = menu.getByRole('button', { name: 'Try again' })
    await retry.waitFor()
    const additional = menu.getByRole('menuitem', { name: other, exact: true })
    assert.equal(await additional.count(), 0)
    fail = false
    await retry.click()
    await menu.getByRole('alert').waitFor({ state: 'detached' })
    await additional.waitFor()
    assert.ok((await editable.textContent()).includes('First edit'))
    await until(async () => (await head()).text.includes('First edit'))

    await page.keyboard.press('Escape')
    await editable.locator('.cm-line').nth(2).click()
    await page.keyboard.press('Shift+ArrowLeft')
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByLabel('Link destination').waitFor()
    await page.keyboard.press('Escape')
    const addProperty = async () => {
      await page.getByRole('button', { name: 'Note actions', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Add property', exact: true }).click()
    }
    const loading = page.waitForRequest('**/assets/property-table-*.js')
    await addProperty()
    await loading
    await editable.locator('.cm-line').nth(2).click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' while loading')
    properties.resolve()
    const field = page.getByLabel('New property name')
    await field.waitFor()
    assert.ok(await editable.evaluate(el => el === document.activeElement), 'Late properties stole focus')
    await page.keyboard.insertText(' still typing')
    await addProperty()
    await until(() => field.evaluate(el => el === document.activeElement))
    await field.fill('status')
    assert.ok((await editable.textContent()).includes('First edit while loading still typing'))
  } finally {
    list.resolve()
    session.resolve()
    properties.resolve()
    await page.context().close()
  }
}

async function verifyRecovery(browser, origin, newcomer) {
  const page = await signedInPage(browser, origin, newcomer, { serviceWorkers: 'block' })
  page.setDefaultTimeout(10000)
  try {
    await page.addInitScript(() => {
      window.classyLocal = async () => {}
      window.classySignedOut = async () => { window.signedOut = true }
    })
    // An older server or a transient failure can omit the optional hints.
    await page.route('**/api/navigation/start', async route => {
      const response = await route.fetch()
      const { user } = await response.json()
      await route.fulfill({ response, json: { user } })
    })
    // Exhaust the initial profile request and its retry. The provider can still recover.
    await page.route('**/api/user', route => route.fulfill({ status: 503, json: {} }), { times: 2 })
    await page.route('**/assets/client-*.js', route => route.abort())
    await page.goto('/')
    await page.locator('#onboarding-name:enabled').waitFor()
    await page.evaluate(() => window.dispatchEvent(new Event('classy-sign-out')))
    await page.waitForFunction(() => window.signedOut)
    assert.equal(await page.evaluate(async () => (await fetch('/api/navigation/session')).json()), null)
  } finally {
    await page.context().close()
  }
}

export async function benchmarkStartup({ origin, req, owner, newcomer, workspace, until, connect }) {
  const runs = Number(process.env.CLASSY_STARTUP_RUNS ?? 30)
  assert.ok(Number.isSafeInteger(runs) && runs > 0)
  await req(owner, 'onboarding', { action: 'complete' })
  const { handle, name } = (await req(owner, 'workspaces')).workspaces[0]
  const { href: redirect } = await req(newcomer, 'navigation/default')
  const notes = 'workspaces/' + workspace + '/notes'
  const { id } = await req(owner, notes, {}, 'POST', 201)
  const sync = 'sync/files/' + id
  const { rev } = await req(owner, sync + '/head')
  const text = 'Startup benchmark'
  await req(owner, sync + '/operations', {
    action: 'edit', op: 'startup', base: rev, text: '# ' + text + '\n\n' + 'Sample paragraph.\n\n'.repeat(50),
  })
  await req(owner, notes + '/' + id + '/shares', { accessLevel: 'view' }, 'PATCH')
  await req(owner, 'navigation/visits', { workspaceId: workspace, resourceId: id, resourceType: 'note' }, 'POST', 204)
  const path = '/' + handle + '/notes/' + id
  const initial = await fetch(origin + '/api/navigation/start', { headers: { cookie: owner, 'X-Classy-Start': 'home' } })
  assert.equal(initial.status, 200)
  const { profile, landing, ...session } = await initial.json()
  assert.deepEqual(profile, await req(owner, 'user'))
  assert.deepEqual(landing, await req(owner, 'navigation/default'))
  assert.deepEqual(session, await req(owner, 'navigation/session'))
  const scenarios = [
    { name: 'login', path: '/', selector: '[data-sign-in-form] input[type=email]:enabled' },
    { name: 'onboarding', path: '/', cookie: newcomer, selector: '#onboarding-name:enabled', redirect },
    { name: 'public', path, selector: 'article', text },
    { name: 'home', path: '/', cookie: owner, selector: '.cm-content[contenteditable=true]', text },
    { name: 'editor', path, cookie: owner, selector: '.cm-content[contenteditable=true]', text },
  ]
  const browser = await firefox.launch()
  try {
    const samples = Object.fromEntries(scenarios.map(s => [s.name, []]))
    for (let i = 0; i < runs; i++) {
      for (const scenario of scenarios) samples[scenario.name].push(await sample(browser, origin, scenario))
    }
    const stats = Object.fromEntries(scenarios.map(s => [s.name, summary(samples[s.name])]))
    console.log(origin, 'Firefox', browser.version(), 'cold start (ms)')
    console.table(stats)
    for (const [route, result] of Object.entries(stats)) {
      assert.ok(result.maxJSBytes <= budgets[route].bytes, route + ' exceeded its JavaScript budget')
      assert.ok(result.maxScripts <= budgets[route].scripts, route + ' loaded too many scripts')
    }
    const other = await req(owner, 'workspaces', { name: 'Another workspace' }, 'POST', 201)
    await verifyEditor(browser, { origin, owner, path, name, other: other.name, text, until, head: () => req(owner, sync + '/head') })
    await verifyRecovery(browser, origin, newcomer)
    await verifyNoteSwitch(browser, { origin, owner, workspace, handle, req, until, connect })
  } finally {
    await browser.close()
  }
}
