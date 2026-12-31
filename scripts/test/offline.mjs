import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { firefox } from 'playwright-core'

export async function signedInPage(browser, origin, cookie, options = {}) {
  const context = await browser.newContext({ ...options, baseURL: origin })
  const page = await context.newPage()
  await context.addCookies(cookie.split('; ').map(pair => {
    const index = pair.indexOf('=')
    return { name: pair.slice(0, index), value: pair.slice(index + 1), url: origin }
  }))
  return page
}

export async function verifyPersonalAgents(origin, cookie, workspace) {
  const browser = await firefox.launch()
  try {
    const page = await signedInPage(browser, origin, cookie)
    page.setDefaultTimeout(8500)
    const button = name => page.getByRole('button', { name, exact: true })
    let fail = true
    await page.route('**/api/user/agents', route => fail
      ? route.fulfill({ status: 503, json: { error: 'private diagnostic' } })
      : route.continue())
    await page.goto('/settings/connections')
    await page.getByText('Confirm your details', { exact: true }).waitFor()
    await page.getByLabel('Name', { exact: true }).fill('Alice')
    await button('Done').click()
    await page.waitForURL('**/settings/connections')
    const empty = page.getByText('No API keys yet', { exact: true })
    const retry = page.getByRole('alert').getByRole('button', { name: 'Try again' })
    await retry.waitFor()
    assert.equal(await empty.count(), 0)
    assert.equal(await page.getByText('private diagnostic').count(), 0)
    fail = false
    await retry.click()
    await empty.waitFor()
    await page.getByText('No connected applications yet').waitFor()
    const checkSpacing = async (target, name) => {
      const section = target.getByRole('heading', { name, exact: true })
      assert.equal(await section.evaluate(heading => {
        const el = heading.closest('section')
        return Math.round(el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom)
      }), 40)
    }
    await checkSpacing(page, 'Connected applications')
    await checkSpacing(page, 'Synced devices')
    const guides = {
      API: 'https://classy.md/docs/api/agent/',
      MCP: 'https://classy.md/docs/features/agents/#connect-an-mcp-app',
      'File sync': 'https://classy.md/docs/guides/connect-drive/#pair-a-device',
    }
    for (const [topic, href] of Object.entries(guides)) {
      const guide = page.getByRole('link', { name: topic + ' setup guide' })
      assert.equal(await guide.getAttribute('href'), href)
      assert.equal(await guide.getAttribute('target'), '_blank')
    }
    await page.getByText('No devices yet').waitFor()
    const actions = await Promise.all(['Connect app', 'Create API key', 'Add device'].map(name => button(name).boundingBox()))
    assert.ok(actions.every(box => box && box.x + box.width === actions[0].x + actions[0].width))
    assert.equal(await page.getByRole('table').count(), 2)
    assert.equal(await page.getByLabel('Search connections').count(), 0)
    await button('Connect app').click()
    const server = page.getByLabel('MCP server URL')
    assert.equal(await server.inputValue(), origin + '/api/mcp')
    await page.keyboard.press('Escape')
    await button('Create API key').click()
    const dialog = page.getByRole('dialog')
    const picker = dialog.getByRole('combobox', {name:'Workspaces'})
    await picker.click()
    await page.getByRole('option').first().click()
    await dialog.getByRole('button',{name:/Copy workspace ID/}).waitFor()
    await dialog.getByLabel('Name', {exact:true}).click()
    await page.getByRole('option').first().waitFor({state:'hidden'})
    assert.equal(await dialog.getByLabel('Restrict workspaces').isChecked(), true)
    await dialog.getByLabel('Name', { exact: true }).fill('Local agent')
    await dialog.getByRole('button', { name: 'Create key' }).click()
    const apiKey = await dialog.getByLabel('API key', { exact: true }).inputValue()
    await button('Done').click()
    const disconnect = button('Revoke Local agent')
    await disconnect.waitFor()
    await button('Edit access for Local agent').click()
    await dialog.getByRole('button',{name:/Copy workspace ID/}).waitFor()
    assert.equal(await dialog.getByLabel('Restrict workspaces').isChecked(), true)
    assert.equal(await dialog.getByLabel('Create and edit notes and files').isChecked(), false)
    await button('Cancel').click()
    const admin = await signedInPage(browser, origin, cookie)
    await admin.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { async writeText(value) { window.copied = value } } })
    })
    const connectionsUrl = '/api/workspaces/' + workspace + '/connections'
    let failConnections = true
    await admin.route(connectionsUrl, route => failConnections
      ? route.fulfill({ status: 503, json: { error: 'private diagnostic' } })
      : route.continue())
    await admin.goto('/settings/workspaces/' + workspace)
    await admin.getByRole('heading', {name:'API & MCP'}).waitFor()
    const banners = ['This is your default workspace', 'Connect your tools'].map(name =>
      admin.getByRole('region', { name, exact: true }))
    for (const banner of banners) await banner.locator('div > svg[aria-hidden="true"]').waitFor()
    assert.equal(await banners[1].getByRole('heading').count(), 0)
    const sections = admin.getByRole('heading', { level: 2, name: /^(API keys|API & MCP)$/ })
    assert.deepEqual(await sections.allTextContents(), ['API & MCP'])
    const integration = sections.first().locator('..')
    assert.equal(await integration.getByRole('region', { name: 'Connect your tools' }).count(), 1)
    assert.equal(await integration.getByRole('combobox', { name: 'External access' }).count(), 1)
    assert.ok(await banners[1].evaluate(el => el.nextElementSibling.querySelector('#integrations') !== null))
    for (const [name,path] of [['API','/api/agent'], ['MCP','/api/mcp']]) {
      await admin.getByRole('button', {name:'Copy ' + name + ' URL'}).click()
      assert.equal(await admin.evaluate(() => window.copied), origin + path)
      assert.equal(await admin.getByRole('link',{name:name+' docs'}).getAttribute('href'), guides[name])
    }
    assert.equal(await admin.getByRole('link',{name:'Manage connections'}).getAttribute('href'), '/settings/connections')
    const members = admin.getByRole('table', { name: 'Members', exact: true })
    const role = members.getByRole('combobox', { name: /Role for/ }).first()
    const memberSearch = admin.getByPlaceholder('Search members...')
    await role.waitFor()
    for (const width of [1280, 768, 375, 320]) {
      await admin.setViewportSize({ width, height: 800 })
      assert.ok(await members.evaluate(table => table.parentElement.scrollWidth <= table.parentElement.clientWidth))
      assert.ok(await role.isVisible())
      assert.ok(await members.getByRole('button', { name: 'Remove' }).first().isVisible())
    }
    await memberSearch.fill('No such member')
    const noMatches = members.getByRole('status')
    assert.equal(await noMatches.innerText(), 'No matching members or invites')
    assert.equal(await noMatches.evaluate(el => el.closest('td').colSpan), 5)
    await memberSearch.fill('')
    await role.waitFor()
    await admin.setViewportSize({width:375,height:800})
    assert.ok(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    for (const banner of banners) assert.equal(await banner.locator('div > svg[aria-hidden="true"]').isVisible(), false)
    await checkSpacing(admin, 'API & MCP')
    await checkSpacing(admin, 'File sync')
    await admin.getByRole('switch', {name:'Allow file sync'}).waitFor()
    const access = admin.getByRole('table', { name: 'Connections used here' })
    await access.getByRole('alert').waitFor()
    failConnections = false
    await access.getByRole('button', { name: 'Try again' }).click()
    await access.waitFor({ state: 'detached' })
    assert.equal(await admin.getByRole('button', { name: 'Create API key' }).count(), 0)
    assert.deepEqual(await (await admin.request.get(connectionsUrl)).json(), { connections: [] })
    for (const method of ['POST', 'DELETE']) {
      const response = await admin.request.fetch(connectionsUrl, { method, headers: { origin }, data: {} })
      assert.ok([404, 405].includes(response.status()), method + ' returned ' + response.status())
    }
    const useKey = async token => (await fetch(origin + '/api/agent/resources?workspaceId=' + workspace, {
      headers: { Authorization: 'Bearer ' + token },
    })).status
    assert.equal(await useKey(apiKey), 200)
    await admin.reload()
    await access.getByText('Personal API keys').waitFor()
    await checkSpacing(admin, 'Connections used here')
    await access.getByRole('button', {name:'Manage'}).click()
    assert.equal(await access.getByText('Local agent').count(), 0)
    await access.getByRole('button', { name: 'Block', exact: true }).click()
    await access.getByText('Blocked', { exact: true }).waitFor()
    await access.getByRole('button', { name: 'Unblock' }).click()
    await access.getByText('Read only', { exact: true }).waitFor()
    await admin.close()
    const search = page.getByLabel('Search connections')
    await search.fill('missing')
    await page.getByText('No matching API keys').waitFor()
    await search.fill('')
    await page.setViewportSize({ width: 375, height: 800 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.ok(await page.getByRole('table', {name:'API keys'}).evaluate(el => el.offsetWidth <= el.parentElement.clientWidth))
    await disconnect.click()
    await button('Cancel').click()
    await disconnect.click()
    await button('Revoke').click()
    await empty.waitFor()
    await button('Add device').click()
    await dialog.getByText(/Classy Editor connects automatically/).waitFor()
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth))
    await dialog.getByLabel('Device name').fill('CLI test')
    await dialog.getByLabel('Workspace').selectOption({index:1})
    await dialog.getByRole('button',{name:'Add device'}).click()
    await dialog.getByLabel('Device token').waitFor()
    await button('Done').click()
    await button('Revoke CLI test').click()
    await dialog.getByRole('button',{name:'Revoke'}).click()
    await button('Revoke CLI test').waitFor({state:'hidden'})
    console.log('Onboarding, API keys, search, synced devices and revocation passed')
  } finally {
    await browser.close()
  }
}

async function openEditor(browser, origin, cookie, handle, note) {
  const page = await signedInPage(browser, origin, cookie)
  const context = page.context()
  await page.goto('/' + handle + '/notes/' + note)
  const editor = page.locator('.cm-content[contenteditable=true]').first()
  await editor.waitFor()
  return { page, editor, context }
}

export async function verifyWriters({ origin, handle, note, a, b, saveDisk, until, readHead }) {
  const browser = await firefox.launch()
  try {
    const [alice, bob] = await Promise.all([a, b].map(cookie => openEditor(browser, origin, cookie, handle, note)))
    const firstLine = editor => editor.locator('.cm-line').first()
    await firstLine(bob.editor).click()
    await firstLine(alice.editor).locator('.cm-ySelectionCaret').first().waitFor({ state: 'attached' })
    const heading = editor => firstLine(editor).evaluate(line => {
      // The presence widget includes a collaborator's name in the line's innerText.
      const copy = line.cloneNode(true)
      copy.querySelectorAll('.cm-ySelectionCaret').forEach(caret => caret.remove())
      return copy.textContent
    })
    await until(async () => (await heading(alice.editor)) === 'Test' && (await heading(bob.editor)) === '# Test').catch(async error => {
      console.error('Visual and Markdown headings', await heading(alice.editor), await heading(bob.editor))
      throw error
    })
    for (const expected of ['# Test', 'Test']) {
      await alice.page.keyboard.press('ControlOrMeta+k')
      const palette=alice.page.getByRole('dialog', {name:'Search'})
      const input=palette.getByRole('combobox')
      await input.fill('>favorite')
      await palette.getByText('Favorite',{exact:true}).waitFor()
      const command = expected === '# Test' ? 'Switch to Markdown editor' : 'Switch to Visual editor'
      await input.fill('>' + command)
      await palette.getByRole('option', { name: new RegExp(command) }).waitFor()
      await input.press('Enter')
      await until(async()=>await heading(alice.editor)===expected)
    }
    const append = async ({ editor, page }, line, value) => {
      await editor.locator('.cm-line').nth(line).click()
      await page.keyboard.press('End')
      await page.keyboard.insertText(value)
    }
    await Promise.all([append(alice, 2, ' live'), append(bob, 3, ' source')])
    const expected = '# Updated\n\nfrom disk live\nlast remote browser source'
    await until(async () => (await readHead()).text === expected.replace('Updated', 'Test'))
    assert.equal(saveDisk(), expected)
    await until(async () => (await readHead()).text === expected)
    for (const { editor } of [alice, bob]) {
      await until(async () => {
        const text = await editor.innerText()
        return text.includes('Updated') && text.includes('from disk live') && text.includes('browser source')
      })
    }
    console.log('Signed-in Visual, Markdown and disk edits converged')
  } finally {
    await browser.close()
  }
}

async function verifyLockedNote(page, editor) {
  const actions = page.getByRole('button', { name: 'Note actions', exact: true })
  const item = name => page.getByRole('menuitem', { name, exact: true })
  async function toggle(action) {
    await Promise.all([
      page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().includes('/notes/') && r.ok()),
      item(action).click(),
    ])
    await page.getByRole('menu').waitFor({ state: 'hidden' })
  }
  await actions.click()
  await toggle('Lock')
  await page.reload()
  await page.getByText('Locked', { exact: true }).first().waitFor()
  await actions.click()
  await item('Unlock').waitFor()
  assert.equal(await item('Add property').count(), 0, 'A locked note must not offer edits in the document menu')
  assert.equal(await item('Find in note').count(), 1)
  await toggle('Unlock')
  await editor.waitFor()
}

async function verifyPendingProperty(page, other) {
  await page.getByRole('button', { name: 'Note actions', exact: true }).click()
  await page.getByRole('menu').waitFor()
  assert.equal(await page.getByText(/Make available offline|Remove offline copy/).count(), 0)
  await page.getByRole('menuitem', { name: 'Add property', exact: true }).click()
  const name = page.getByLabel('New property name')
  await name.fill('unfinished')
  const leave = page.locator('[data-sidebar-tree-id="workspace"][data-sidebar-note-id="' + other + '"]').first()
  const prompt = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' })
  await leave.click()
  await prompt.getByRole('button', { name: 'Cancel' }).click({ timeout: 3500 })
  assert.equal(await name.inputValue(), 'unfinished')
  await leave.click()
  await prompt.getByRole('button', { name: 'Discard' }).click({ timeout: 3500 })
  await page.waitForURL('**/notes/' + other)
}

async function verifyDraftOwner({ page, editor, note, readHead, until }) {
  // Disconnect only the writer. The second tab remains online with the same storage.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    window.dispatchEvent(new Event('offline'))
  })
  const marker = 'LocalDraft' + Date.now()
  await editor.locator('.cm-line').last().click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(marker)
  await page.waitForFunction(async ({ note, marker }) => {
    const user = localStorage.getItem('classy-offline-account')
    const draft = JSON.parse(localStorage.getItem('classy-draft-' + user + ':' + note))
    const locks = await navigator.locks.query()
    return draft?.text.includes(marker) && locks.held.some(lock => lock.name === 'classy-writer-' + draft.writer)
  }, { note, marker }, { timeout: 5000 })
  const reader = await page.context().newPage()
  try {
    await reader.goto(page.url())
    const peer = reader.locator('.cm-content[contenteditable=true]').first()
    await peer.waitFor()
    assert.ok(!(await peer.innerText()).includes(marker))
    assert.ok(!(await readHead()).text.includes(marker))
    // Reloading releases the original lock and restores the writer's network.
    await page.reload()
    await editor.waitFor()
    await until(async () => (await peer.innerText()).includes(marker))
    await until(async () => (await readHead()).text.includes(marker))
    for (const text of [await editor.innerText(), await peer.innerText(), (await readHead()).text]) {
      assert.equal(text.split(marker).length, 2, 'Only one client should publish a draft')
    }
    await page.waitForFunction(() => !Object.keys(localStorage).some(k => k.startsWith('classy-draft-')))
    console.log('Sibling tab leaves a live draft alone and receives its recovered text once')
  } finally {
    await reader.close()
  }
}

function waitForCachedNote(page, noteId) {
  return page.waitForFunction(id => {
    const user = localStorage.getItem('classy-offline-account')
    return JSON.parse(localStorage.getItem('classy-recent-' + user) ?? '[]')[0] === id
  }, noteId)
}

export async function verifyPropertyConflict({ origin, req, a, b, workspace, until }) {
  // The mixed-editor scenario leaves one writer in Markdown mode.
  for (const cookie of [a, b]) {
    await req(cookie, 'user/config', { config: { editor: { previews: { markdown: true } } } }, 'PATCH')
  }
  const notes = 'workspaces/' + workspace + '/notes'
  const { id: note } = await req(a, notes, {}, 'POST', 201)
  const { handle } = (await req(a, 'workspaces')).workspaces[0]
  const markdown = title => '---\ntitle: ' + title + '\n---\nBody'
  const path = notes + '/' + note + '/shares'
  const share = accessLevel => req(a, path, { email: 'bob@classy.test', accessLevel }, 'PUT')
  const sync = 'sync/files/' + note
  const head = () => req(a, sync + '/head')
  await req(a, sync + '/operations', { action: 'edit', op: 'property-conflict', base: (await head()).rev, text: markdown('Original') })
  await share('edit')
  const browser = await firefox.launch()
  try {
    const [alice, bob] = await Promise.all([a, b].map(cookie => openEditor(browser, origin, cookie, handle, note)))
    const { page, context } = bob
    const field = editor => editor.locator('.cm-property-value textarea')
    const edit = async ({ editor }, value) => {
      await field(editor).fill(value)
      await field(editor).press('Tab')
    }
    await page.waitForFunction(() => navigator.serviceWorker.controller)
    await waitForCachedNote(page, note)
    await context.setOffline(true)
    await page.reload()
    await bob.editor.waitFor()
    assert.equal(await field(bob.editor).inputValue(), 'Original')
    await edit(bob, 'Local')
    const draft = () => page.evaluate(id => {
      const user = localStorage.getItem('classy-offline-account')
      return JSON.parse(localStorage.getItem('classy-draft-' + user + ':' + id))?.text
    }, note)
    await until(async () => (await draft()) === markdown('Local'))
    await edit(alice, 'Remote')
    await until(async () => (await head()).text === markdown('Remote'))

    await share('view')
    await context.setOffline(false)
    await page.getByRole('button', { name: 'Review', exact: true }).click()
    const dialog = page.getByRole('dialog')
    const local = dialog.getByLabel('Your offline copy')
    assert.equal(await local.inputValue(), markdown('Local'))
    assert.equal(await dialog.getByLabel('Current document').inputValue(), markdown('Remote'))
    assert.equal(await local.isEditable(), false)
    assert.equal(await dialog.getByRole('button', { name: 'Publish edited copy' }).count(), 0)
    assert.equal((await head()).text, markdown('Remote'))
    await dialog.getByRole('button', { name: 'Close', exact: true }).first().click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await draft(), markdown('Local'))

    await share('edit')
    await page.reload()
    await dialog.waitFor()
    assert.equal(await local.inputValue(), markdown('Local'))
    await local.fill(markdown('Combined'))
    await dialog.getByRole('button', { name: 'Publish edited copy' }).click()
    await until(async () => (await head()).text === markdown('Combined'))
    await until(async () => (await draft()) === undefined)
    await until(async () => (await field(alice.editor).inputValue()) === 'Combined')
    console.log('Same-property offline edits survived a downgrade and merged after edit access returned')
  } finally { await browser.close() }
}

export async function verifyOffline({ origin, cookie, handle, workspace, note, other, readHead, until }) {
  const browser = await firefox.launch()
  try {
    const { page, editor, context } = await openEditor(browser, origin, cookie, '~' + workspace, other)
    await page.waitForURL('/' + handle + '/notes/' + other)
    await page.waitForFunction(() => navigator.serviceWorker.controller)
    await waitForCachedNote(page, other)
    const open = async id => {
      await page.goto('/' + handle + '/notes/' + id)
      await editor.waitFor()
    }
    await open(note)
    await waitForCachedNote(page, note)
    await verifyLockedNote(page, editor)
    await verifyPendingProperty(page, other)
    await open(note)
    await waitForCachedNote(page, note)
    await verifyDraftOwner({ page, editor, note, readHead, until })
    await waitForCachedNote(page, note)
    assert.equal(await page.evaluate(async id => {
      const response = await caches.match('/api/collab/' + id + '/session')
      return (await response.json()).token
    }, note), '')
    await context.setOffline(true)
    await open(other)
    const otherMarker = 'Background' + Date.now()
    await editor.click()
    await page.keyboard.type(otherMarker)
    // Load a language and typeset a formula for the first time while offline.
    await page.keyboard.insertText('\n\n```lua\nlocal total = 42\n```\n\n$$\n\\frac{1}{2}\n$$')
    const lua = editor.locator('.cm-line').filter({ hasText: 'local total = 42' })
    await lua.locator('.tok-keyword').waitFor()
    assert.equal(await lua.locator('.tok-number').innerText(), '42')
    await editor.locator('.katex-display .katex-html .mfrac').waitFor()
    assert.ok(await page.evaluate(async () => (await document.fonts.load('16px KaTeX_Main')).length > 0))
    await page.goto('/')
    await editor.waitFor()
    await editor.click()
    const marker = 'Offline' + Date.now()
    await page.keyboard.type(marker)
    const logo = readFileSync('public/assets/email-logo.png')
    await editor.evaluate((element, content) => {
      const transfer = new DataTransfer()
      transfer.items.add(new File([Uint8Array.from(atob(content), c => c.charCodeAt(0))], 'Offline.png', { type: 'image/png' }))
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', { value: transfer })
      element.dispatchEvent(event)
    }, logo.toString('base64'))
    await page.waitForFunction(() => document.body.innerText.includes('classy-upload:'))
    await page.reload()
    await editor.waitFor()
    await page.waitForFunction(text => document.body.innerText.includes(text), marker)
    await page.evaluate(() => { window.offlineDocument = document })
    await context.setOffline(false)
    await until(async () => {
      const { text } = await readHead()
      return text.includes(marker) && text.includes('Offline.png') && !text.includes('classy-upload:')
    })
    await until(async () => (await readHead(other)).text.includes(otherMarker))
    assert.equal(await page.evaluate(() => window.offlineDocument === document), true)
    console.log('Automatic offline access and reconnect replay passed for active and background notes')
    await page.waitForFunction(() => !Object.keys(localStorage).some(k => k.startsWith('classy-draft-')))
    await editor.waitFor()
    const image = editor.locator('img.cm-preview-image[alt="Offline.png"]')
    await image.waitFor({ timeout: 7000 })
    // Playwright treats the pending Promise itself as truthy. Poll the resolved URL.
    const digest = createHash('sha256').update(logo).digest('hex')
    const cachedMedia = () => page.evaluate(async ({ digest, note }) => {
      const cache = await caches.open('classy-active-media')
      for (const request of await cache.keys()) {
        const response = await cache.match(request)
        if (response?.headers.get('X-Classy-Digest') === digest &&
            response.headers.get('X-Classy-Notes')?.split(',').includes(note)) return request.url
      }
      return null
    }, { digest, note })
    let mediaUrl
    await until(async () => {
      mediaUrl = await cachedMedia()
      return Boolean(mediaUrl)
    })
    await context.setOffline(true)
    await page.reload()
    await editor.waitFor()

    await image.waitFor({ timeout: 7000 })
    assert.ok(await image.evaluate(async img => { await img.decode(); return img.naturalWidth }))
    const media = await page.evaluate(async url => {
      const cache = await caches.open('classy-active-media')
      if (!await cache.match(url)) throw new Error('Offline.png was evicted during offline reload')
      const response = await fetch(url)
      return response.ok && (await response.blob()).size
    }, mediaUrl)
    assert.equal(media, logo.length)
    await context.setOffline(false)
    await page.waitForFunction(() => !document.querySelector('.cm-editor[data-offline=true]'))
    await editor.waitFor()
    await page.waitForFunction(() =>
      document.querySelector('.cm-content[contenteditable=true] img.cm-preview-image[alt="Offline.png"]')?.naturalWidth > 0)
    await page.getByRole('button', { name: 'User menu' }).click()
    await page.getByText('Sign out', { exact: true }).click()
    await page.waitForURL('**/login')
    assert.deepEqual(await page.evaluate(async () => (await caches.keys()).filter(k => k.startsWith('classy-') && !k.startsWith('classy-static-'))), [])
    assert.equal(await page.evaluate(() => localStorage.getItem('classy-offline-account')), null)
  } finally {
    await browser.close()
  }
}

export async function verifyPublicNote({ origin, handle, note, share }) {
  const browser = await firefox.launch()
  try {
    const page = await browser.newPage({ baseURL: origin })
    const path = '/' + handle + '/notes/' + note
    const endpoint = origin + '/api/navigation/public' + path
    const read = async () => {
      const response = await fetch(endpoint)
      assert.equal(response.status, 200)
      assert.match(response.headers.get('cache-control'), /no-store/)
      return response.json()
    }
    assert.equal(await read(), null)
    await share('comment')
    const data = await read()
    assert.deepEqual(Object.keys(data).sort(), ['accessLevel', 'html', 'title'])
    assert.equal(data.accessLevel, 'comment')
    await page.goto(path)
    await page.getByRole('article').getByText('Updated', { exact: true }).waitFor()
    assert.equal(await page.locator('.cm-editor, [contenteditable=true]').count(), 0)
    assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1)
    const login = await page.getByRole('link', { name: /log in to comment/i }).getAttribute('href')
    assert.equal(new URL(login, origin).searchParams.get('redirect'), path)
    await share('off')
    assert.equal(await read(), null)
    await page.reload()
    await page.waitForURL('**/login?**')
    assert.equal(new URL(page.url()).searchParams.get('redirect'), path)
    assert.equal(await page.locator('article').count(), 0)
    console.log('Anonymous public note, sign-in redirect and revocation passed')
  } finally {
    await browser.close()
  }
}
