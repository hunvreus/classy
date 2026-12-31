import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { signedInPage } from './offline.mjs'

// Hold the first handshake open so the edit cannot be acknowledged before
// the sidebar switch. The return still needs a fresh permission check.
export async function verifyNoteSwitch(browser, { origin, owner, workspace, handle, req, until, connect }) {
  const root = 'workspaces/' + workspace
  await req(owner, root + '/settings', { config: { files: { allowed: { images: true } } } }, 'PATCH')
  const form = new FormData()
  form.append('files', new Blob([readFileSync('public/assets/email-logo.png')], { type: 'image/png' }), 'Switch.png')
  const upload = await fetch(origin + '/api/' + root + '/uploads', {
    method: 'POST', headers: { cookie: owner, origin }, body: form,
  })
  assert.equal(upload.status, 200, await upload.text())
  const first = '# First\n\n![[Switch.png]]\n\nBody First'
  const create = async text => {
    const { id } = await req(owner, root + '/notes', {}, 'POST', 201)
    const file = 'sync/files/' + id
    const { rev } = await req(owner, file + '/head')
    await req(owner, file + '/operations', { action: 'edit', base: rev, op: 'seed', text })
    return id
  }
  const a = await create(first)
  const b = await create('# Second\n\nBody Second')
  const page = await signedInPage(browser, origin, owner, { serviceWorkers: 'block' })
  page.setDefaultTimeout(8000)
  const allowSocket = Promise.withResolvers()
  const allowReturn = Promise.withResolvers()
  const downloads = []
  let sockets = 0
  let checks = 0
  let recovery = 0
  const row = id => page.locator('[data-sidebar-tree-id="workspace"][data-sidebar-note-id="' + id + '"]').first()
  const body = title => page.locator('.cm-content').filter({ hasText: 'Body ' + title })
  const ready = title => page.locator('.cm-content[contenteditable=true]').filter({ hasText: 'Body ' + title })
  try {
    await page.routeWebSocket(url => url.pathname === '/notes/' + a, async socket => {
      sockets++
      await allowSocket.promise
      socket.connectToServer()
    })
    await page.route('**/api/collab/' + a + '/session', async route => {
      if (++checks > 1) {
        await allowReturn.promise
      }
      await route.continue()
    })
    page.on('request', request => {
      if (new URL(request.url()).pathname.endsWith('/content')) downloads.push(request)
      if (new URL(request.url()).pathname.startsWith('/api/sync/files/' + a + '/')) recovery++
    })
    await page.goto('/' + handle + '/notes/' + a)
    const image = page.locator('img.cm-preview-image[src]').first()
    const decoded = () => image.evaluate(async img => { await img.decode(); return img.naturalWidth })
    await ready('First').waitFor()
    assert.ok(await decoded())
    assert.equal(await ready('First').evaluate(el => el === document.activeElement), false)
    await until(() => page.evaluate(async () => (await (await caches.open('classy-active-media')).keys()).length > 0))
    assert.equal(downloads.length, 1, 'Preview and offline storage must share the initial image download')
    await ready('First').locator('.cm-line').last().click()
    await page.keyboard.press('End')
    await page.keyboard.insertText('Ω')
    await page.waitForFunction(id => !!localStorage.getItem('classy-draft-' + localStorage.getItem('classy-offline-account') + ':' + id), a)
    await row(b).click({ position: { x: 55, y: 12 } })
    await ready('Second').waitFor()
    await row(a).click({ position: { x: 55, y: 12 } })
    await body('First').waitFor()
    await until(() => checks > 1)
    assert.equal(await body('First').getAttribute('contenteditable'), 'false')
    allowReturn.resolve()
    await ready('First').waitFor()
    assert.ok((await ready('First').textContent()).includes('Ω'))
    assert.equal(recovery, 0, 'A live writer must not publish through the offline HTTP path')
    assert.equal(checks, 2)
    assert.equal(sockets, 1)
    await ready('First').locator('.cm-line').last().click()
    await page.keyboard.press('End')
    await page.keyboard.insertText('Π')
    const peer = await connect(owner, 'collab/' + a + '/session')
    const { awareness } = peer.provider
    const present = () => [...awareness.getStates()].some(([client, state]) => client !== awareness.clientID && state.user?.id)
    allowSocket.resolve()
    const head = () => req(owner, 'sync/files/' + a + '/head')
    await until(async () => (await head()).text.includes('ΩΠ'))
    await page.waitForFunction(id => !localStorage.getItem('classy-draft-' + localStorage.getItem('classy-offline-account') + ':' + id), a)
    assert.equal((await head()).text, first + 'ΩΠ')
    assert.ok(await decoded())
    assert.equal(downloads.length, 2, 'Reopening must check the image once, including preview replacement')
    assert.ok(await downloads[1].headerValue('if-none-match'), 'Reopening must revalidate the saved image')
    await until(present)
    await row(b).click({ position: { x: 55, y: 12 } })
    await ready('Second').waitFor()
    await until(() => !present())
    peer.text.insert(peer.text.length, ' from peer')
    await until(() => page.evaluate(async id => {
      const cache = await caches.open('classy-data-' + localStorage.getItem('classy-offline-account'))
      const text = await (await cache.match('/offline/text/' + id))?.json()
      return text?.endsWith('ΩΠ from peer')
    }, a))
    await row(a).click({ position: { x: 55, y: 12 } })
    await ready('First').waitFor()
    await until(present)
    assert.ok((await ready('First').textContent()).includes('ΩΠ from peer'))
    assert.equal(sockets, 1, 'The hidden writer must remain connected without presence')
    assert.equal(checks, 3)
    const created = await verifyCreate(page, { root, req, owner, until })
    await row(a).click({ position: { x: 55, y: 12 } })
    await ready('First').waitFor()
    await row(created).click({ position: { x: 55, y: 12 } })
    const reopened = page.locator('.cm-content[contenteditable=true]').filter({ hasText: 'New note test' })
    await reopened.waitFor()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await reopened.evaluate(el => el === document.activeElement), false, 'Creation focus replayed on return')
    await verifyLock(page, { create, handle, downloads })
  } finally {
    allowSocket.resolve()
    allowReturn.resolve()
    await page.context().close()
  }
}

async function verifyLock(page, { create, handle, downloads }) {
  const paragraphs = 'Paragraph.\n\n'.repeat(18)
  const id = await create('# Lock test\n\n' + paragraphs +
    '![[Switch.png]]\n\n| State | Meaning |\n| --- | --- |\n| Draft | Not ready |\n| | |\n\n' + paragraphs)
  await page.goto('/' + handle + '/notes/' + id + '?classy_perf=1')
  const editor = page.locator('.cm-content[contenteditable=true]')
  await editor.waitFor()
  const scroller = page.locator('.cm-scroller')
  await scroller.evaluate(el => { el.scrollTop = (el.scrollHeight - el.clientHeight) / 2 })
  await page.waitForFunction(() => document.querySelector('img.cm-preview-image')?.naturalWidth)
  const downloaded = downloads.length
  const session = '**/api/collab/' + id + '/session'
  const hoverTable = async () => {
    const { x, y, width, height } = await page.locator('.md-table-header').boundingBox()
    await page.mouse.move(x + width / 2, y + height / 2)
    await page.mouse.move(x + 3, y + 3)
  }
  const plus = page.locator('.md-table-add[data-border]')
  await hoverTable()
  assert.equal(await plus.count(), 1)
  const stable = await scroller.evaluateHandle(el => {
    const image = el.querySelector('img.cm-preview-image')
    const top = el.scrollTop
    const width = el.querySelector('.md-table-header').getBoundingClientRect().width
    const src = image.src
    return () => {
      const row = Array.from(el.querySelectorAll('.md-table-row')).at(-1)
      return top > 0 && el.isConnected && el.scrollTop === top &&
        image.isConnected && image.src === src && image.naturalWidth > 0 &&
        row?.getBoundingClientRect().width === width && getComputedStyle(row).borderBottomWidth === '1px'
    }
  })
  for (const action of ['Lock', 'Unlock']) {
    await page.getByRole('button', { name: 'Note actions', exact: true }).click()
    const item = page.getByRole('menuitem', { name: action, exact: true })
    await item.waitFor()
    const release = Promise.withResolvers()
    await page.route(session, async route => { await release.promise; await route.continue() }, { times: 1 })
    let mounted
    try {
      await Promise.all([page.waitForRequest(session), item.click()])
      await page.getByRole('menu').waitFor({ state: 'hidden' })
      assert.equal(await editor.count(), 0)
      await hoverTable()
      assert.equal(await page.locator('.md-table-add').count(), 0)
      assert.ok(await stable.evaluate(check => check()), action + ' changed the view while waiting for access')
      mounted = await page.evaluate(() => performance.getEntriesByName('classy:workspace.note.editor-mounted').length)
    } finally {
      release.resolve()
    }
    await page.waitForFunction(before => performance.getEntriesByName('classy:workspace.note.editor-mounted').length > before, mounted)
    assert.ok(await stable.evaluate(check => check()), action + ' changed the view after access was confirmed')
    assert.equal(await editor.count(), action === 'Lock' ? 0 : 1)
    assert.equal(await page.locator('.md-table-editable .md-table-add').count(), action === 'Lock' ? 0 : 2)
    await hoverTable()
    assert.equal(await plus.count(), action === 'Lock' ? 0 : 1)
    assert.equal(downloads.length, downloaded, action + ' fetched the image again')
  }
}

async function verifyCreate(page, { root, req, owner, until }) {
  const sessions = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/collab/')) sessions.push(path)
  })
  const created = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/' + root + '/notes' && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'New note', exact: true }).first().click()
  const response = await created
  assert.equal(response.status(), 201)
  const { id } = await response.json()
  await page.waitForURL(url => url.pathname.endsWith('/notes/' + id))
  const editor = page.locator('.cm-content[contenteditable=true]')
  await editor.waitFor()
  await until(() => editor.evaluate(el => el === document.activeElement))
  await page.keyboard.insertText('New note test')
  const head = () => req(owner, 'sync/files/' + id + '/head')
  await until(async () => (await head()).text.includes('New note test'))
  assert.equal((await head()).text, 'New note test')
  assert.ok(!sessions.includes('/api/collab/' + id + '/session'), 'Creation must deliver the first session')
  return id
}
