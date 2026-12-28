import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { firefox } from 'playwright-core'
import { signedInPage } from './offline.mjs'
import { pdf } from './file-viewer.mjs'
import { verifyDesktopStartup, verifyDriveStartup } from './desktop-startup.mjs'

function menuRow(control) {
  return control.evaluate(el => {
    const style = getComputedStyle(el)
    return [el.offsetWidth, el.offsetHeight, style.paddingLeft, style.paddingRight, style.borderRadius]
  })
}

async function verifyScrollBorders(page, scroller) {
  const sidebar = page.locator('[data-sidebar="content"]').first()
  const borders = () => page.evaluate(() => {
    const visible = (selector, edge) => {
      const style = getComputedStyle(document.querySelector(selector))
      return parseFloat(style['border' + edge + 'Width']) > 0 &&
        style['border' + edge + 'Color'] !== 'rgba(0, 0, 0, 0)'
    }
    return [
      visible('header', 'Bottom'),
      visible('[data-sidebar="header"]', 'Bottom'),
      visible('[data-sidebar="footer"]', 'Top'),
    ]
  })
  const scroll = (target, top) => target.evaluate(async (element, top) => {
    element.scrollTop = top
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return element.scrollTop
  }, top)
  assert.deepEqual(await borders(), [false, false, false])
  // Growing the list must show the footer border even before the first scroll.
  const style = await page.addStyleTag({ content: `
    .cm-content, img[alt="Photo.png"], [data-sidebar="content"] > :first-child { min-height: 180vh !important }
  ` })
  assert.equal(await scroll(sidebar, 0), 0)
  assert.equal(await scroll(scroller, 0), 0)
  assert.deepEqual(await borders(), [false, false, true])
  const bounds = await sidebar.boundingBox()
  const documentBounds = await scroller.boundingBox()
  assert.equal(await scroll(sidebar, 32), 32)
  assert.deepEqual(await borders(), [false, true, true])
  assert.deepEqual(await sidebar.boundingBox(), bounds)
  assert.equal(await scroll(scroller, 1), 1)
  assert.deepEqual(await borders(), [true, true, true])
  assert.deepEqual(await scroller.boundingBox(), documentBounds)
  const bottom = await sidebar.evaluate(el => el.scrollHeight - el.clientHeight)
  assert.ok(bottom > 32)
  assert.equal(await scroll(sidebar, bottom - 1), bottom - 1)
  assert.deepEqual(await borders(), [true, true, true])
  assert.equal(await scroll(sidebar, bottom), bottom)
  assert.deepEqual(await borders(), [true, true, false])
  assert.deepEqual(await sidebar.boundingBox(), bounds)
  await scroll(sidebar, 0)
  assert.deepEqual(await borders(), [true, false, true])
  await scroll(scroller, 0)
  assert.deepEqual(await borders(), [false, false, true])
  await style.evaluate(el => el.remove())
  // The list can shrink back to fit without its scroll position changing.
  assert.equal(await scroll(scroller, 0), 0)
  assert.equal(await sidebar.evaluate(el => el.scrollTop), 0)
  assert.deepEqual(await borders(), [false, false, false])
}

async function answerSavePrompt(page, name) {
  const prompt = page.getByRole('alertdialog', { name: 'Save changes?' })
  await prompt.getByRole('button', { name, exact: true }).click()
  await prompt.waitFor({ state: 'hidden' })
}

async function verifyDetailsToggle(page, precedingLabel) {
  const toggle = page.locator('header button[aria-label="Open details"]')
  await toggle.waitFor()
  assert.ok(await toggle.evaluate((el, label) => {
    const separator = el.previousElementSibling
    const previous = separator.previousElementSibling
    const bounds = separator.getBoundingClientRect()
    return el === el.parentElement.lastElementChild && separator.getAttribute('role') === 'separator' &&
      bounds.width > 0 && bounds.height > 0 && bounds.right <= el.getBoundingClientRect().left &&
      (previous.getAttribute('aria-label') ?? previous.textContent) === label
  }, precedingLabel), 'The separated details toggle should be the rightmost header control')
}

async function verifyCompactHeader(page, precedingLabel, heading) {
  const viewport = page.viewportSize()
  try {
    await page.setViewportSize({ width: 390, height: 600 })
    await page.locator('header time').waitFor({ state: 'hidden' })
    await verifyDetailsToggle(page, precedingLabel)
    const toggle = page.locator('header button[aria-label="Open details"]')
    assert.ok(await toggle.evaluate(el => {
      const header = el.closest('header')
      return header.scrollWidth <= header.clientWidth && el.getBoundingClientRect().right <= window.innerWidth
    }), 'Details should stay within the mobile header')
    await toggle.click()
    const close = page.getByRole('button', { name: 'Close details panel' })
    await close.waitFor()
    await page.getByRole('button', { name: 'Table of contents', exact: true }).click()
    await page.getByRole('button', { name: heading, exact: true }).click()
    await close.waitFor({ state: 'hidden' })
  } finally {
    await page.setViewportSize(viewport)
  }
}

async function verifyLocalCreation(page) {
  const button = name => page.getByRole('button', { name, exact: true })
  const item = name => page.getByRole('menuitem', { name, exact: true })
  const title = name => page.locator('header').getByRole('heading', { name, exact: true })
  const draft = title('Untitled.md')
  const save = button('Save')
  const editor = page.locator('.cm-content').first()
  await page.keyboard.press('ControlOrMeta+n')
  await draft.waitFor()
  assert.ok(await save.isEnabled())
  await editor.evaluate(el => { window.draftEditor = el })
  await page.keyboard.insertText('# First heading')
  await title('First heading.md').waitFor()
  await button('Open details').click()
  await button('First heading').waitFor()
  await button('File details').click()
  const details = page.getByRole('group', { name: 'File details' })
  await details.getByText('15 bytes').waitFor()
  assert.equal(await details.getByText(/^(Created|Updated)$/).count(), 0)
  assert.equal(await page.locator('header time').count(), 0)
  assert.deepEqual(await page.evaluate(() => window.saveDialogs), [])
  await save.click()
  await page.waitForFunction(() => window.saveDialogs.length === 1)
  await title('First heading.md').waitFor()
  assert.equal(await page.evaluate(() => window.saveDialogs[0].name), 'First heading.md')
  assert.ok(await save.isEnabled(), 'Canceling the picker should keep the draft')
  await page.keyboard.press('ControlOrMeta+s')
  await title('Saved.md').waitFor()
  await details.getByText('/Documents/Saved.md').waitFor()
  await details.getByText('Created', { exact: true }).waitFor()
  await details.getByText('Updated', { exact: true }).waitFor()
  const updated = page.locator('header time')
  await updated.waitFor()
  assert.equal(await updated.getAttribute('datetime'), '2025-01-02T00:00:00.000Z')
  assert.equal(await button('Saved.md').getAttribute('data-active'), 'true')
  assert.ok(await save.isDisabled())
  assert.ok(await editor.evaluate(el => el === window.draftEditor))
  const mod = await page.evaluate(() => /Mac/.test(navigator.platform)) ? 'Meta' : 'Control'
  await editor.press(mod + '+z')
  await editor.locator('.cm-placeholder').waitFor()
  assert.ok(await save.isEnabled())
  await editor.press(mod + '+Shift+z')
  await details.getByText('15 bytes').waitFor()
  assert.ok(await save.isDisabled())
  await editor.press('End')
  await page.keyboard.insertText(' changed')
  assert.equal(await updated.getAttribute('datetime'), '2025-01-02T00:00:00.000Z')
  await save.click()
  await page.waitForFunction(() => window.savedAgain)
  assert.deepEqual(await page.evaluate(() => window.savedAgain), ['saved', 'first', '# First heading changed'])
  await page.locator('header time[datetime="2025-01-03T00:00:00.000Z"]').waitFor()
  await title('Saved.md').waitFor()
  assert.equal(await page.evaluate(() => window.saveDialogs.length), 2)
  await button('Table of contents').click()
  await button('First heading changed').click()
  await page.waitForFunction(() => document.activeElement === window.draftEditor)

  await button('Local file actions').click()
  await item('Add property').click()
  await page.getByLabel('New property name').fill('status')
  const value = page.getByLabel('New property value')
  await value.fill('draft')
  assert.ok(await save.isEnabled(), 'Typing a property must protect the unsaved file before blur')
  await page.waitForFunction(() => window.dirty)
  await value.press('ControlOrMeta+s')
  await page.waitForFunction(() => window.savedAgain[2].includes('status: draft'))
  await page.waitForFunction(() => !window.dirty)
  assert.ok(await save.isDisabled())
  const status = page.getByLabel('status', { exact: true })
  await status.fill('ready')
  await status.press('ControlOrMeta+s')
  await page.waitForFunction(() => window.savedAgain[2].includes('status: ready'))
  assert.equal(await page.evaluate(() => window.savedAgain[2].split('---').at(-1).trim()), '# First heading changed')
  await button('Nested.txt').click()
  await title('Nested.txt').waitFor()
  await details.getByText('text/plain').waitFor()
  await details.getByText('Updated', { exact: true }).waitFor()
  assert.equal(await details.getByText('Created', { exact: true }).count(), 0)
  assert.equal(await button('Table of contents').count(), 0)
  assert.equal(await page.getByRole('button', { name: /^Editor:/ }).count(), 0)
  await button('Close details').click()

  await button('My folder').click({ button: 'right' })
  await item('New folder').click()
  const input = page.getByRole('textbox', { name: 'Folder name' })
  await page.locator('[role=menu]').waitFor({ state: 'detached' })
  await input.waitFor()
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Folder name')
  await page.keyboard.insertText('Drafts')
  await page.keyboard.press('Enter')
  await button('Drafts').waitFor()
  await button('My folder').hover()
  await button('Actions for My folder').click()
  await item('New note').click()
  await page.locator('[role=menu]').waitFor({ state: 'detached' })
  await draft.waitFor()
  await page.keyboard.insertText('In')
  await page.keyboard.press('ControlOrMeta+n')
  await answerSavePrompt(page, 'Cancel')
  await page.waitForFunction(() => document.activeElement === document.querySelector('.cm-content'))
  await page.keyboard.insertText(' folder')
  await page.keyboard.press('ControlOrMeta+n')
  await answerSavePrompt(page, 'Save')
  await button('Inside.md').waitFor()
  assert.deepEqual(await page.evaluate(() => window.saveDialogs.at(-1)), { parent: 'dir', text: 'In folder', name: 'In folder.md' })
  await draft.waitFor()
  await editor.locator('.cm-placeholder').waitFor()
  await editor.press('/')
  const slash = page.locator('.cm-slashMenu')
  await slash.waitFor()
  assert.match(await slash.innerText(), /Table/)
  for (const name of ['Image', 'File', 'Divider']) {
    await slash.getByRole('option', { name, exact: true }).waitFor()
  }
  await page.keyboard.press('Escape')
  await editor.press('Backspace')
  await page.keyboard.insertText('Temporary')
  await button('Inside.md').click()
  await answerSavePrompt(page, 'Discard')
  await title('Inside.md').waitFor()
  assert.equal(await page.evaluate(() => window.saveDialogs.length), 3)
}

async function openTestFolder(page) {
  const mac = await page.evaluate(() => /Mac/.test(navigator.platform))
  if (mac) await page.evaluate(() => { window.chooseFolder = true })
  await page.keyboard.press(mac ? 'Meta+o' : 'Control+Shift+o')
}

// This page loads only the packaged assets. Simulate the trusted IPC methods
// separately so network access from a signed-out local session fails the test.
async function verifyDeviceSettings(page) {
  const requests = []
  page.on('request', request => {
    if (!request.url().includes('/test-editor/') && request.url().startsWith('http')) requests.push(request.url())
  })
  const button = name => page.getByRole('button', { name, exact: true })
  await page.goto('/test-editor/index.html#device')
  const mac = await page.evaluate(() => /Mac/.test(navigator.platform))
  const openLabels = mac ? ['Open…'] : ['Open file…', 'Open folder…']
  const user = button('User menu')
  await user.waitFor()
  assert.equal((await user.boundingBox()).width, 32)
  assert.equal((await user.locator('[data-slot=avatar]').boundingBox()).width, 24)
  await user.hover()
  assert.ok(await user.evaluate(el => parseFloat(getComputedStyle(el).borderTopLeftRadius) >= el.clientWidth / 2))
  const header = page.locator('[data-sidebar=header]')
  const picker = header.getByRole('button', { name: 'Local files', exact: true })
  await picker.waitFor()
  assert.equal(await header.getByText(/^(Settings|Sign in)$/).count(), 0)
  const footer = page.locator('[data-sidebar=footer]')
  const userPosition = await user.boundingBox()
  assert.equal(await footer.getByRole('button').count(), 2)
  assert.equal(await footer.getByText('Sign in').count(), 0)
  assert.deepEqual(await menuRow(picker), await menuRow(header.getByRole('button', { name: /^Search/ })))
  const empty = page.locator('[data-slot=empty]')
  await empty.locator('[data-slot=empty-icon] svg').waitFor()
  assert.equal(await header.getByRole('button', { name: /^Open/ }).count(), openLabels.length)
  for (const name of ['New note', ...openLabels]) {
    await header.getByRole('button', { name, exact: true }).waitFor()
    assert.equal(await empty.getByRole('button', { name }).getAttribute('data-size'), 'sm')
  }
  const viewport = page.viewportSize()
  for (const size of [viewport, { width: 390, height: 400 }]) {
    await page.setViewportSize(size)
    const [note, ...pickers] = await empty.getByRole('button').evaluateAll(buttons =>
      buttons.map(el => el.getBoundingClientRect().toJSON()))
    assert.equal(pickers.length, openLabels.length)
    assert.ok(pickers.every(button => button.y === pickers[0].y))
    assert.ok([note, ...pickers].every(button => button.x >= 0 && button.right <= size.width && button.bottom <= size.height))
  }
  await page.setViewportSize(viewport)
  await user.waitFor()
  await user.click()
  assert.equal((await page.getByRole('menuitem').last().textContent()).trim(), 'Sign in')
  assert.ok(await page.getByRole('menuitem', { name: 'Notifications' }).isDisabled())
  await page.getByRole('menuitem', { name: 'Help', exact: true }).click()
  for (const name of ['Documentation', 'Support', 'Community']) {
    await page.getByRole('menuitem', { name }).waitFor()
  }
  await page.getByRole('menuitem', { name: /Keyboard shortcuts/ }).click()
  await page.getByRole('dialog', { name: 'Keyboard shortcuts' }).waitFor()
  // A menu still listening for outside clicks can immediately close the reopened menu.
  assert.equal(await page.locator('[data-slot=dropdown-menu-content]').count(), 0)
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await user.click()
  await page.getByRole('menuitem', { name: 'Sign in' }).waitFor()
  await page.getByRole('menuitem', { name: 'Settings' }).click()
  await page.getByRole('heading', { name: 'Preferences' }).waitFor()
  await button('Back to app').click()
  await footer.getByRole('button', { name: /Manage servers/ }).waitFor()
  await page.keyboard.press('ControlOrMeta+,')
  await page.getByRole('heading', { name: 'Preferences' }).waitFor()
  assert.ok(await button('Account').isDisabled())
  assert.ok(await button('Preferences').isEnabled())
  assert.equal(await footer.getByText('Sign in').count(), 0)
  assert.deepEqual(await user.boundingBox(), userPosition)
  await user.click()
  assert.ok(await page.getByRole('menuitem', { name: 'Notifications' }).isDisabled())
  assert.equal((await page.getByRole('menuitem').last().textContent()).trim(), 'Sign in')
  await page.getByRole('menuitem', { name: 'Help', exact: true }).click()
  await page.getByRole('menuitem', { name: /Keyboard shortcuts/ }).click()
  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await shortcuts.waitFor()
  assert.deepEqual(await shortcuts.locator('dt').filter({ hasText: /^Open/ }).allTextContents(), openLabels)
  await page.keyboard.press('Escape')
  await shortcuts.waitFor({ state: 'detached' })
  await page.getByRole('heading', { name: 'Preferences' }).waitFor()
  for (const label of ['Share note views', 'Comment button', 'File previews', 'Note previews', 'Link previews']) {
    assert.ok(await page.getByRole('switch', { name: label }).isDisabled())
  }
  assert.equal(await page.getByRole('combobox', { disabled: true }).count(), 2)
  assert.equal(await page.getByRole('combobox', { disabled: false }).count(), 3)
  for (const name of ['Slash commands', 'Formatting toolbar', 'Editor summary']) {
    assert.ok(await page.getByRole('switch', { name }).isEnabled())
  }
  await button('Back to app').click()
  await page.keyboard.press('ControlOrMeta+o')
  await page.getByText('Local draft.md', { exact: true }).first().waitFor()
  await page.locator('.cm-content').first().press('End')
  await page.keyboard.type(' offline')
  const signIn = page.getByRole('menuitem', { name: 'Sign in', exact: true })
  await picker.click()
  assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['Local files', 'Sign in'])
  assert.equal(await page.getByRole('menuitem', { name: 'Local files' }).getAttribute('aria-current'), 'page')
  await signIn.click()
  await answerSavePrompt(page, 'Cancel')
  await signIn.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => window.workspaceRequested), undefined)
  await page.keyboard.press('ControlOrMeta+s')
  await page.waitForFunction(() => window.writes.length === 1)
  assert.match(await page.evaluate(() => window.writes[0]), / offline/)
  await picker.press('Enter')
  await signIn.click()
  await page.waitForFunction(() => window.workspaceRequested)
  await page.evaluate(() => window.openLocal('drop'))
  await page.waitForFunction(() => {
    const canvas = document.querySelector('canvas')
    return canvas && canvas.getContext('2d').getImageData(10, 10, 1, 1).data.join() === '255,0,0,255'
  })
  await button('Pages.pdf').locator('svg[data-symbol=pdf-01]').waitFor()
  await page.getByRole('button', { name: /^Search/ }).click()
  const search = page.getByRole('dialog', { name: 'Search local files' })
  await search.getByRole('option', { name: 'Pages.pdf' }).locator('svg[data-symbol=pdf-01]').waitFor()
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'detached' })
  await openTestFolder(page)
  await button('Nested.txt').waitFor()
  await button('My folder').click()
  await button('Nested.txt').waitFor({ state: 'detached' })
  const searchKey = await page.evaluate(() => /Mac/.test(navigator.platform)) ? 'Meta+k' : 'Control+k'
  await page.keyboard.press(searchKey)
  await search.getByRole('combobox').fill('content match')
  await search.getByRole('option', { name: /Nested.txt.*In contents/ }).waitFor()
  await search.getByRole('combobox').fill('nEsTeD')
  await search.getByRole('option', { name: /Nested.txt.*My folder/ }).waitFor()
  await page.keyboard.press('Enter')
  await page.locator('header').getByText('Nested.txt', { exact: true }).waitFor()
  assert.equal(await button('Nested.txt').getAttribute('data-active'), 'true')
  assert.equal(await page.evaluate(() => window.revealed), undefined)
  await search.waitFor({ state: 'detached' })
  // Search can discover a new file in a directory that was already expanded.
  await page.evaluate(() => { window.newFile = true })
  await page.keyboard.press(searchKey)
  await search.getByRole('combobox').fill('added')
  await search.getByRole('option', { name: /Added.md.*My folder/ }).click()
  await page.locator('header').getByText('Added.md', { exact: true }).waitFor()
  await button('Added.md').waitFor()
  assert.equal(await button('Added.md').getAttribute('data-active'), 'true')
  await search.waitFor({ state: 'detached' })
  await page.keyboard.press(searchKey)
  await search.getByRole('combobox').fill('definitely absent')
  await search.getByText('No matches', { exact: true }).waitFor()
  const reads = await page.evaluate(() => window.folderReads)
  await search.getByRole('combobox').fill('>Nested')
  await search.getByText('No matching actions', { exact: true }).waitFor()
  await search.getByRole('combobox').fill('>preferences')
  await search.getByRole('option', { name: /Preferences/ }).click()
  await page.getByRole('heading', { name: 'Preferences' }).waitFor()
  assert.equal(await page.evaluate(() => window.folderReads), reads)
  await button('Back to app').click()
  await page.locator('header').getByText('Added.md', { exact: true }).waitFor()
  await page.keyboard.press(searchKey)
  await search.getByRole('combobox').fill('>Open folder')
  await search.getByRole('option', { name: mac ? /Open…/ : /Open folder…/ }).waitFor()
  assert.equal(await search.getByRole('option').count(), 1)
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'detached' })
  await verifyLocalCreation(page)
  assert.deepEqual(requests, [])
  assert.deepEqual(await page.evaluate(() => window.policyViolations), [])
  await page.evaluate(() => { window.delayHosts = true })
  await footer.getByRole('button', { name: /Manage servers/ }).click()
  await page.waitForFunction(() => window.finishHosts)
  const pendingPicker = page.getByRole('dialog', { name: 'Loading servers…' })
  assert.equal(await pendingPicker.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
  assert.equal(await page.getByText('Manage servers', { exact: true }).count(), 0)
  await page.keyboard.press('Tab')
  assert.ok(await pendingPicker.evaluate(el => el.contains(document.activeElement)))
  await page.evaluate(() => window.finishHosts())
  await page.getByRole('radio', { name: 'Classy Cloud app.classy.md', exact: true }).waitFor()
  assert.equal(await page.getByText('Official', { exact: true }).count(), 0)
  for (const text of ['Classy Cloud', 'Studio', new URL(page.url()).host]) {
    const label = page.getByRole('radiogroup').getByText(text, { exact: true })
    assert.equal(await label.evaluate(el => getComputedStyle(el).fontWeight), '500')
  }
  await button('Done').click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })

  const show = async (workspace, provider) => {
    await page.evaluate(([id, provider]) => window.overlay('sync', id, provider), [workspace, provider])
    await page.getByRole('dialog').waitFor()
  }
  const close = async () => {
    await button('Done').click()
    await page.getByRole('dialog').waitFor({ state: 'detached' })
  }
  const offline = page.getByRole('switch', { name: 'Keep available offline' })
  await show('one', 'finder')
  await offline.waitFor()
  assert.equal(await offline.isChecked(), false)
  await button('Start sync').click()
  await button('Show in Finder').waitFor()
  await offline.click()
  await page.waitForFunction(() => window.folders[0]?.mode === 'offline')
  await button('Pause').click()
  await button('Resume').waitFor()
  await close()
  await show('two', 'explorer')
  assert.equal(await offline.isChecked(), false)
  await button('Start sync').click()
  await button('Show in File Explorer').waitFor()
  assert.deepEqual(await page.evaluate(() => window.folders.map(f => [f.workspace, f.mode, f.paused])),
    [['one', 'offline', true], ['two', 'onDemand', false]])
  await close()
  await show('three', null)
  await page.getByLabel('Local folder name').waitFor()
  assert.equal(await offline.count(), 0)
  await button('Cancel').click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
}

async function verifyNotifications(page, handle) {
  const user = page.getByRole('button', { name: 'User menu' })
  const item = page.getByRole('menuitem', { name: 'Notifications' })
  const inbox = page.getByRole('dialog', { name: 'Notifications' })
  await user.click()
  await item.focus()
  await page.keyboard.press('ArrowRight')
  await inbox.getByText('No notifications', { exact: true }).waitFor()
  assert.ok((await inbox.boundingBox()).width <= 321)
  await page.keyboard.press('Escape')
  await inbox.waitFor({ state: 'detached' })
  await item.waitFor()
  await page.keyboard.press('Escape')
  await item.waitFor({ state: 'detached' })

  const endpoint = '**/api/user/notifications'
  const createdAt = new Date().toISOString()
  const notifications = [
    { id: 'one', title: 'A new comment on Design notes', actionUrl: '/' + handle + '/trash', createdAt, readAt: null },
    { id: 'two', title: 'Your export is ready', resourceType: 'export', actionUrl: '/download', createdAt, readAt: null },
  ]
  const reads = []
  await page.route(endpoint, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { notifications, settings: [] } })
    const body = route.request().postDataJSON()
    reads.push(body)
    for (const row of notifications) {
      if (body.action === 'readAll' || body.notificationIds?.includes(row.id)) row.readAt = createdAt
    }
    return route.fulfill({ json: { ok: true } })
  })
  const viewport = page.viewportSize()
  await page.setViewportSize({ width: 390, height: 450 })
  await page.goto('/' + handle)
  await page.locator('header [data-sidebar=trigger]').first().click()
  const dot = '.bg-editor-caret'
  await user.locator(dot).waitFor()
  await user.click()
  await item.locator(dot).waitFor()
  await item.click()
  await inbox.getByRole('link', { name: 'Download' }).waitFor()
  const bounds = await inbox.boundingBox()
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y >= 0 && bounds.y + bounds.height <= 450)
  await inbox.getByText(notifications[0].title).click()
  await inbox.locator(dot).nth(1).waitFor({ state: 'detached' })
  assert.equal(await inbox.locator(dot).count(), 1)
  await user.locator(dot).waitFor()
  await item.locator(dot).waitFor()
  await inbox.getByRole('button', { name: 'Mark all as read' }).click()
  await user.locator(dot).waitFor({ state: 'detached' })
  assert.equal(await item.locator(dot).count(), 0)
  assert.deepEqual(reads, [{ action: 'readMany', notificationIds: ['one'] }, { action: 'readAll' }])
  await page.keyboard.press('Escape')
  await inbox.waitFor({ state: 'detached' })
  await page.getByRole('menuitem', { name: 'Help', exact: true }).click()
  const docs = page.getByRole('menuitem', { name: 'Documentation', exact: true })
  await docs.waitFor()
  const link = await docs.boundingBox()
  assert.ok(link.x >= 0 && link.x + link.width <= 390)
  await page.getByRole('menuitem', { name: 'Help', exact: true }).click()
  await docs.waitFor({ state: 'detached' })
  await item.click()
  await page.evaluate(() => { window.beforeNotification = document })
  await inbox.getByRole('link', { name: 'See details' }).click()
  await page.waitForURL('**/' + handle + '/trash')
  await inbox.waitFor({ state: 'detached' })
  await item.waitFor({ state: 'detached' })
  assert.ok(await page.evaluate(() => window.beforeNotification === document), 'Notifications should use client navigation')
  await page.unroute(endpoint)
  await page.setViewportSize(viewport)
  await page.goto('/' + handle)
  await user.waitFor()
}

// Disk and native dialogs use IPC fixtures. Workspace copies use the real server.
async function verifyNoteDetails(page) {
  const button = name => page.getByRole('button', { name, exact: true })
  const notes = '**/api/workspaces/*/notes/*/'
  const createdAt = new Date().toISOString()
  const events = ['share.created', 'note.created', 'note.renamed', 'note.moved', 'ref.rewritten']
    .map(type => ({ type, id: type, actor: null, createdAt }))
  await page.route(notes + 'events', route => route.fulfill({ json: { events, viewers: [] } }))
  await page.route(notes + 'history', route => route.fulfill({ json: {
    history: [{ id: 'edit', actors: [], number: 2, current: false, createdAt }],
  } }))
  await page.route(notes + 'refs', route => route.fulfill({ json: {
    backlinks: [{ note: { id: 'back', name: 'Related note', path: 'Folder', url: '/related' }, refs: [] }],
    outbound: [
      ['unresolved', 'missing.md'],
      ['note', 'Another note'],
      ['file', 'very long attachment name '.repeat(5) + '.png'],
    ].map(([type, name]) => ({
      id: name, kind: type === 'file' ? 'image' : 'link', rawHref: 'Folder/' + name, resolvedPath: null,
      target: { id: type + '-id', name, type, url: null },
    })),
  } }))
  await verifyDetailsToggle(page, 'Note actions')
  await verifyCompactHeader(page, 'Note actions', 'Local draft edited!')
  await button('Open details').click()
  const sidebar = page.locator('[data-side=right]')
  await sidebar.getByRole('button', { name: 'Comments', exact: true }).click()
  await sidebar.getByText('No comments yet', { exact: true }).waitFor()
  assert.equal(await sidebar.getByText(/^(Open|Resolved)$/).count(), 0)
  await button('Links').click()
  const rows = sidebar.locator('[data-size=multiline]')
  await rows.nth(3).waitFor()
  assert.equal(await rows.count(), 4)
  const workspace = new URL(page.url()).pathname.split('/')[1]
  const href = name => rows.filter({ hasText: name }).getAttribute('href')
  assert.equal(await href('missing.md'), null)
  assert.equal(await href('Related note'), '/' + workspace + '/notes/back')
  assert.equal(await href('Another note'), '/' + workspace + '/notes/note-id')
  assert.equal(await href('very long attachment'), '/' + workspace + '/files/file-id')
  for (const row of await rows.all()) {
    const meta = row.getByText('Folder', { exact: true })
    await meta.waitFor()
    const bounds = await row.boundingBox()
    const text = await meta.boundingBox()
    assert.ok(bounds.height >= 48 && text.y + text.height <= bounds.y + bounds.height, 'A two-line row clipped its path')
    assert.ok(await row.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight))
  }
  await page.locator('header time').click()
  assert.equal(await button('Activity').getAttribute('aria-pressed'), 'true')
  for (const name of ['pen-01', 'share-08', 'file-add', 'input-cursor-text', 'folder-input', 'link-01']) {
    await sidebar.locator('svg[data-symbol="' + name + '"]').first().waitFor()
  }
  await button('Close details').click()
}

export async function verifyLocalFiles(origin, cookie, handle) {
  const browser = await firefox.launch()
  const bundle = mkdtempSync(join(tmpdir(), 'classy-local-ui-'))
  try {
    const page = await signedInPage(browser, origin, cookie)
    page.setDefaultTimeout(9000)
    const button = name => page.getByRole('button', { name, exact: true })
    await page.addInitScript(() => { delete Navigator.prototype.serviceWorker })
    await page.goto('/' + handle)
    await button('New note').waitFor()
    assert.equal(await page.locator('[data-sidebar=header]').getByText('Settings', { exact: true }).count(), 0)
    assert.equal(await page.locator('[data-sidebar=footer]').getByRole('button').count(), 1)
    const avatar = button('User menu').locator('[data-slot=avatar]')
    const avatarBox = await avatar.boundingBox()
    await button('User menu').click()
    assert.equal((await page.getByRole('menuitem').last().textContent()).trim(), 'Sign out')
    const menuSettings = page.getByRole('menuitem', { name: 'Settings', exact: true })
    assert.equal(await menuSettings.getAttribute('href'), '/settings/preferences')
    await menuSettings.click()
    await page.getByRole('heading', { name: 'Preferences' }).waitFor()
    assert.deepEqual(await avatar.boundingBox(), avatarBox)
    await button('User menu').click()
    await page.getByRole('menuitem', { name: 'Notifications' }).click()
    const inbox = page.getByRole('dialog', { name: 'Notifications' })
    await inbox.getByText('No notifications', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await inbox.waitFor({ state: 'detached' })
    await page.keyboard.press('Escape')
    await menuSettings.waitFor({ state: 'detached' })
    await page.getByRole('link', { name: 'Back to app' }).click()
    await button('New note').waitFor()
    await page.getByRole('button', { name: /^Search/ }).click()
    const workspaceSearch = page.getByRole('dialog', { name: 'Search', exact: true })
    await workspaceSearch.getByRole('combobox').fill('>toggle sidebar')
    await workspaceSearch.getByRole('option', { name: /Toggle sidebar/ }).waitFor()
    await page.keyboard.press('Escape')
    await workspaceSearch.waitFor({ state: 'detached' })
    await verifyNotifications(page, handle)
    assert.equal(await page.getByText('On this computer', { exact: true }).count(), 0)
    assert.equal(await button('Open local files').count(), 0)
    execFileSync(process.execPath, ['apps/desktop/hosts/build.mjs', bundle, 'editor'])
    await verifyDesktopStartup(browser, origin, bundle)
    const drive = join(bundle, 'drive')
    execFileSync(process.execPath, ['apps/desktop/hosts/build.mjs', drive])
    await verifyDriveStartup(browser, origin, drive)
    const localLabel = page.getByText('Files and folders', { exact: true })
    const workspace = page.getByText('Workspace', { exact: true }).first()
    const trash = page.getByRole('link', { name: 'Trash', exact: true })
    await page.route('**/test-editor/*', route => {
      const name = new URL(route.request().url()).pathname.split('/').at(-1)
      if (!/^(?:hosts\.css|index\.html|[\w.-]+\.m?js)$/.test(name)) return route.abort()
      return route.fulfill({ path: join(bundle, name) })
    })
    const errors = []
    page.on('pageerror', err => errors.push(err.message))
    await page.addInitScript(({ png, preview }) => {
      if (!location.pathname.startsWith('/test-editor/')) {
        window.classyLocal = async () => { location.assign('/test-editor/index.html') }
        window.classyManageHosts = async () => { window.changedServer = true }
        window.classySyncStatus = async () => window.testSync ?? null
        window.classySync = async workspace => { window.clickedSync = workspace }
        return
      }
      window.policyViolations = []
      window.addEventListener('securitypolicyviolation', event => {
        window.policyViolations.push([event.violatedDirective, event.blockedURI])
      })
      const item = { name: 'Local draft.md', folder: false, id: 'test', root: 'test' }
      const folder = { name: 'My folder', folder: true, id: 'dir', root: 'dir' }
      const roots = []
      const created = []
      window.saveDialogs = []
      const dates = { createdAt: Date.UTC(2025, 0, 1), updatedAt: Date.UTC(2025, 0, 2) }
      const device = location.hash === '#device'
      let attempts = device ? 2 : 0
      let provider
      window.folders = []
      window.folderReads = 0
      window.overlay = (overlay, workspace, kind) => {
        provider = kind
        window.dispatchEvent(new CustomEvent('classy-controls', {
          detail: { screen: 'editor', host: location.origin, dark: true, overlay, workspace },
        }))
      }
      window.writes = []
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copied = value } } })
      const notify = action => window.dispatchEvent(new CustomEvent('classy-controls', {
        detail: { screen: 'local', host: location.origin, dark: false, connected: !device, intent: action ? { action, id: crypto.randomUUID() } : null },
      }))
      window.openLocal = notify
      window.__TAURI__ = { core: {
        async invoke(channel, request) {
          const { action, input } = request
          if (channel === 'controls') {
            if (action === 'start') notify()
            if (action === 'server') window.overlay('server')
            if (action === 'close') window.overlay()
            if (action === 'workspace') {
              window.workspaceRequested = true
              window.destination = input.path
            }
            return
          }
          const get = async path => (await fetch('/api/' + path)).json()
          if (channel === 'hosts') {
            const cloud = 'https://app.classy.md'
            const studio = 'https://studio.example.com'
            if (window.delayHosts) {
              window.delayHosts = false
              await new Promise(resolve => { window.finishHosts = resolve })
            }
            return { cloud, selected: cloud, list: [cloud, location.origin, studio], names: { [studio]: 'Studio' } }
          }
          if (channel === 'settings' && device) {
            const folders = window.folders
            if (action === 'spaces') return {
              user: 'owner', provider,
              items: ['one', 'two', 'three'].map(id => ({ id, name: 'Studio ' + id })),
            }
            if (action === 'connect') folders.push({ ...input, paused: false, device: input.workspace })
            const entry = folders.find(f => f.device === input.device)
            if (action === 'offline') entry.mode = input.offline ? 'offline' : 'onDemand'
            if (action === 'toggle') entry.paused = !entry.paused
            return structuredClone({ config: { folders, root: 'Classy' }, states: {}, issues: {}, retryable: [] })
          }
          if (channel === 'settings') {
            if (action === 'spaces') {
              const user = await get('user')
              return { user: user.id, origin: location.origin, profile: user, items: (await get('workspaces')).workspaces }
            }
            if (action === 'destination') {
              const path = 'workspaces/' + input.workspace
              return { ...await get(path), ...await get(path + '/entries') }
            }
          }
          if (channel !== 'files' || 'user' in input) throw Error('Unexpected access to local files')
          const { id, text } = input
          switch (action) {
            case 'dirty': window.dirty = input.value === 'true'; return true
            case 'openWith': {
              const draft = { ...item, name: 'Opened.markdown', id: 'openWith', root: 'openWith' }
              roots.push(draft)
              return { entries: [draft], skipped: ['Gone.md'] }
            }
            case 'list':
              if (++attempts === 1) return { error: 'permission' }
              if (attempts === 2) await new Promise(resolve => { window.finishRetry = resolve })
              return [...roots]
            case 'folder': roots.push(folder); return [folder]
            case 'createFolder': {
              if (id !== folder.id) throw Error('Unexpected parent')
              const child = { ...folder, id: 'drafts', name: input.name }
              created.push(child)
              return child
            }
            case 'download': window.documentDownload = input; return null
            case 'textMatches': return {
              hits: input.query === 'content match' && JSON.parse(input.ids).includes('child') ? ['child'] : [],
              incomplete: false,
            }
            case 'children': {
              window.folderReads++
              if (id !== folder.id) return []
              const children = [{ ...item, name: 'Nested.txt', id: 'child', root: 'dir' }]
              if (window.newFile) children.push({ ...item, name: 'Added.md', id: 'added', root: 'dir' })
              return [...children, ...created]
            }
            case 'reveal': window.revealed = id; return true
            case 'path': return '/Documents/' + (id === 'child' ? 'My folder/Nested.txt' : roots.find(root => root.id === id)?.name)
            case 'file':
              if (window.chooseFolder) {
                window.chooseFolder = false
                roots.push(folder)
                return [folder]
              }
              if (!roots.includes(item)) roots.push(item)
              return [item]
            case 'drop': {
              if (device) {
                const file = { ...item, name: 'Pages.pdf', id: 'pdf', root: 'pdf' }
                roots.push(file)
                return [file]
              }
              const photo = { ...item, name: 'Photo.png', id: 'image', root: 'image' }
              roots.push(photo)
              return [photo]
            }
            case 'copy': {
              const body = new FormData()
              body.append('files', new File([window.writes.at(-1)], item.name))
              body.set('destinationFolderId', input.folder)
              const response = await fetch('/api/workspaces/' + input.workspace + '/uploads', { method: 'POST', body })
              return response.json()
            }
            case 'read':
              if (id === 'pdf') return { bytes: preview, version: 'preview', dates }
              if (!device && !window.finishRead) await new Promise(resolve => { window.finishRead = resolve })
              if (id === 'image') return { bytes: png, version: 'photo', dates }
              return {
                bytes: btoa(window.writes.at(-1) ?? '# Local draft'), version: 'original',
                dates: { createdAt: id === 'child' ? null : dates.createdAt, updatedAt: Date.now() - 300_000 },
              }
            case 'saveNew': {
              window.saveDialogs.push({ parent: input.parent, text, name: input.name })
              if (window.saveDialogs.length === 1) return null
              const entry = input.parent
                ? { ...item, name: 'Inside.md', id: 'inside', root: 'dir' }
                : { ...item, name: 'Saved.md', id: 'saved', root: 'saved' }
              if (input.parent) created.push(entry)
              else roots.push(entry)
              window.writes.push(text)
              return { entry, version: 'first', parents: input.parent ? [folder] : [], dates }
            }
            case 'save':
              if (window.rejectSave) {
                window.rejectSave = false
                return { error: 'changed' }
              }
              if (window.delaySave) await new Promise(resolve => { window.finishSave = resolve })
              window.writes.push(text)
              if (id === 'saved') window.savedAgain = [id, input.version, text]
              return { entry: roots.find(entry => entry.id === id) ?? item, version: 'saved',
                dates: { ...dates, updatedAt: Date.UTC(2025, 0, 3) } }
            case 'remove':
              // A native reply can arrive after React renders the busy state.
              await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
              roots.splice(roots.findIndex(entry => entry.id === id), 1)
              return true
            default: throw Error('Unexpected local command')
          }
        },
      } }
    }, { png: readFileSync('public/assets/email-logo.png').toString('base64'), preview: Buffer.from(pdf()).toString('base64') })
    await page.reload()
    await trash.waitFor()
    assert.ok((await workspace.boundingBox()).y < (await trash.boundingBox()).y)
    assert.equal(await localLabel.count(), 0)
    await page.getByRole('button', { name: /Manage servers/ }).click()
    await page.waitForFunction(() => window.changedServer)
    const sync = async status => page.evaluate(status => {
      window.testSync = status
      window.dispatchEvent(new Event('classy-sync'))
    }, status)
    const footer = page.locator('[data-sidebar=footer]')
    await sync('attention')
    await button('Sync needs attention').click()
    await page.waitForFunction(() => !!window.clickedSync)
    await sync('stopped')
    await button('Sync stopped').waitFor()
    await sync('offline')
    await footer.getByText('Offline', { exact: true }).waitFor()
    assert.equal(await button('Offline').count(), 0)
    await sync('connected')
    await footer.getByText('Offline', { exact: true }).waitFor({ state: 'detached' })
    const header = page.locator('[data-sidebar=header]')
    const picker = header.locator('[data-sidebar=menu-button]').first()
    const server = footer.getByRole('button', { name: 'Manage servers, ' + origin })
    const positions = () => Promise.all([
      picker, header.getByRole('button', { name: /^Search/ }), button('User menu'), server,
    ].map(control => control.boundingBox()))
    const connected = await positions()
    assert.deepEqual(await menuRow(picker), await menuRow(header.getByRole('button', { name: /^Search/ })))
    assert.ok(connected[2].x + connected[2].width < connected[3].x)
    assert.equal(connected[2].y, connected[3].y)
    assert.equal(await footer.getByRole('button').count(), 2)
    await picker.click()
    assert.equal((await page.getByRole('menuitem').first().textContent()).trim(), 'Local files')
    await page.getByRole('menuitem', { name: 'Local files', exact: true }).click()
    const plus = button('Open local files')
    const options = button('Files and folders options')
    const actionsVisible = async visible => {
      for (const action of [plus, options]) {
        assert.equal(await action.evaluate(el => getComputedStyle(el).opacity), visible ? '1' : '0')
      }
    }
    await plus.waitFor()
    await header.getByRole('button', { name: 'Local files', exact: true }).waitFor()
    await server.waitFor()
    assert.deepEqual(await positions(), connected)
    assert.deepEqual(await menuRow(picker), await menuRow(header.getByRole('button', { name: /^Search/ })))
    const checkLocalPicker = async signedIn => {
      await picker.click()
      assert.equal((await page.getByRole('menuitem').first().textContent()).trim(), 'Local files')
      await page.getByRole('menuitem', { name: signedIn ? 'Manage workspaces' : 'Sign in', exact: true }).waitFor()
      assert.equal(await page.getByRole('menuitem', { name: signedIn ? 'Sign in' : 'Manage workspaces', exact: true }).count(), 0)
      await page.keyboard.press('Escape')
      await page.getByRole('menu').waitFor({ state: 'detached' })
    }
    await checkLocalPicker(true)
    await button('User menu').click()
    await page.getByRole('menuitem', { name: 'Sign out' }).waitFor()
    assert.equal((await page.getByRole('menuitem').last().textContent()).trim(), 'Sign out')
    assert.equal(await footer.getByRole('button', { name: 'Sign in' }).count(), 0)
    assert.ok(await page.getByRole('menuitem', { name: 'Notifications' }).isDisabled())
    await page.getByRole('menuitem', { name: 'Settings' }).click()
    await page.getByRole('heading', { name: 'Preferences' }).waitFor()
    assert.ok(await button('Account').isEnabled())
    assert.deepEqual(await button('User menu').boundingBox(), connected[2])
    assert.deepEqual(await server.boundingBox(), connected[3])
    await button('User menu').click()
    await page.getByRole('menuitem', { name: 'Sign out' }).waitFor()
    await page.keyboard.press('Escape')
    await button('Back to app').click()
    assert.equal(await trash.count(), 0)
    assert.equal(await workspace.count(), 0)
    await page.mouse.move(1, 1)
    await actionsVisible(false)
    await localLabel.hover()
    await actionsVisible(true)
    await page.mouse.move(1, 1)
    await plus.focus()
    await actionsVisible(true)
    await page.keyboard.press('Tab')
    assert.ok(await options.evaluate(el => document.activeElement === el))
    await actionsVisible(true)
    await localLabel.click()
    assert.equal(await button('On this computer').count(), 0)
    assert.ok((await plus.boundingBox()).x < (await options.boundingBox()).x)
    const error = page.getByText('Classy needs permission to access this item.', { exact: true })
    await error.waitFor()
    const box = await error.boundingBox()
    await button('Retry').click()
    const spin = button('Retrying…')
    await spin.waitFor()
    assert.equal(await spin.isDisabled(), true)
    assert.deepEqual(await error.boundingBox(), box)
    await page.evaluate(() => window.finishRetry())
    await page.getByText('Drop files or folders here', { exact: true }).waitFor()
    // Delay the first disk read to check the pending frame.
    let loadingToggle
    try {
      await plus.click()
      const mac = await page.evaluate(() => /Mac/.test(navigator.platform))
      const pickers = mac ? [/^Open…/] : [/^Open file…/, /^Open folder…/]
      assert.equal(await page.getByRole('menuitem', { name: /^Open/ }).count(), pickers.length)
      for (const name of pickers) {
        const item = page.getByRole('menuitem', { name })
        assert.ok(await item.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().height < 40))
      }
      await page.getByRole('menuitem', { name: pickers[0] }).click()
      const pending = page.getByRole('status', { name: 'Opening local file…' })
      await pending.locator('[data-slot="skeleton"]').first().waitFor()
      loadingToggle = await pending.locator('[role=separator] + [data-symbol=panel-right]').boundingBox()
      assert.equal(await page.locator('[data-sidebar=content]').getByText(/^Opening /).count(), 0)
      await button('Local draft.md').waitFor()
      assert.equal((await pending.boundingBox()).height, page.viewportSize().height)
    } finally {
      await page.evaluate(() => window.finishRead())
    }
    const editor = page.locator('.cm-content[contenteditable="true"]').first()
    await editor.waitFor()
    const save = button('Save')

    assert.equal(await save.getAttribute('data-variant'), 'default')
    assert.equal(await save.getAttribute('data-size'), 'sm')
    assert.equal((await save.boundingBox()).height, (await button('Local file actions').boundingBox()).height)
    assert.ok(await save.evaluate(el => el.previousElementSibling.getAttribute('aria-label') === 'Local file actions'))
    await verifyDetailsToggle(page, 'Save')
    assert.deepEqual(await button('Open details').locator('svg').boundingBox(), loadingToggle)
    await verifyCompactHeader(page, 'Save', 'Local draft')
    await page.getByRole('button', { name: 'Updated 5 min ago' }).click()
    const info = page.getByRole('group', { name: 'File details' })
    await info.getByText('Updated', { exact: true }).waitFor()
    await info.getByText('Created', { exact: true }).waitFor()
    await button('Close details').click()
    await info.waitFor({ state: 'hidden' })
    assert.ok(await save.isDisabled())
    assert.equal(await button('Close local file').count(), 0)
    const reveal = await page.evaluate(() => /Mac/.test(navigator.platform)
      ? 'Reveal in Finder' : navigator.platform.startsWith('Win') ? 'Show in File Explorer' : 'Open containing folder')
    const menu = page.locator('[role=menu][data-state=open]')
    async function checkActions(expected) {
      await menu.waitFor()
      const actions = await menu.getByRole('menuitem').allTextContents()
      assert.deepEqual(actions.map(text => text.trim()), expected)
      assert.equal(await menu.getByRole('separator').count(), Number(expected.includes('Remove from sidebar')) + Number(expected.includes('New folder')))
    }
    const fileActions = ['Rename or move…', reveal, 'Copy path', 'Copy to workspace…', 'Remove from sidebar']
    await page.locator('header [title="/Documents/Local draft.md"]').waitFor()
    await button('Local draft.md').hover()
    await page.locator('[data-sidebar=content] [title="/Documents/Local draft.md"]').waitFor()
    assert.equal(await page.locator('header').getByText('Local', { exact: true }).count(), 0)
    await button('Local file actions').click()
    await menu.getByRole('menuitem', { name: 'Copy path' }).click()
    await page.waitForFunction(() => window.copied === '/Documents/Local draft.md')
    await button('Actions for Local draft.md').click()
    await checkActions(fileActions)
    await menu.getByRole('menuitem', { name: reveal }).click()
    await page.waitForFunction(() => window.revealed === 'test')
    await button('Local draft.md').click({ button: 'right' })
    await checkActions(fileActions)
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    await verifyScrollBorders(page, page.locator('.cm-scroller').first())
    await button('Editor: Visual').click()
    await button('Editor: Markdown').locator('svg[data-symbol=pen-line]').waitFor()
    await button('Local file actions').click()
    await menu.getByRole('menuitem', { name: 'Download', exact: true }).hover()
    await page.getByRole('menuitem', { name: 'HTML', exact: true }).click()
    await page.locator('[role=menu]').last().waitFor({ state: 'detached' })
    await page.waitForFunction(() => window.documentDownload?.name === 'Local draft.html')
    assert.ok(await page.evaluate(() => window.documentDownload.text.includes('<h1>Local draft</h1>')))
    await button('Local file actions').click()
    const addProperty = menu.getByRole('menuitem', { name: 'Add property' })
    const [findLeft, addLeft] = await menu.evaluate(element => {
      const items = [...element.querySelectorAll('[role=menuitem]')]
      return ['Find in note', 'Add property'].map(text => {
        const item = items.find(node => node.textContent.trim() === text)
        const label = [...item.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim())
        const range = document.createRange()
        range.selectNodeContents(label)
        return range.getBoundingClientRect().left
      })
    })
    assert.equal(findLeft, addLeft)
    await addProperty.click()
    await page.getByLabel('New property name').waitFor()
    await page.keyboard.press('Escape')
    await page.getByLabel('New property name').waitFor({ state: 'hidden' })
    await button('Editor: Visual').locator('svg[data-symbol=code-xml]').click()
    await button('Editor: Markdown').waitFor()
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' edited')
    assert.ok(await save.isEnabled())
    await button('Local draft.md').click()
    assert.equal(await page.getByRole('alertdialog').count(), 0)
    assert.ok(await save.isEnabled())
    await page.locator('[data-sidebar=header] button').first().click()
    await menu.getByRole('menuitem').nth(1).click()
    await answerSavePrompt(page, 'Cancel')
    assert.equal(await page.locator('header').getByText(/Unsaved/).count(), 0)
    assert.ok(await save.isEnabled())
    await button('Actions for Local draft.md').click()
    assert.ok(await menu.getByRole('menuitem', { name: 'Copy to workspace…' }).isDisabled())
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    await page.evaluate(() => { window.rejectSave = true })
    await save.click()
    await page.getByText(/This file changed on disk/).waitFor()
    assert.ok(await save.isEnabled(), 'A failed save must leave the draft editable')
    assert.equal(await page.evaluate(() => window.writes.length), 0)
    await page.keyboard.press('ControlOrMeta+s')
    await page.waitForFunction(() => window.writes.length === 1)
    assert.ok(await save.isDisabled())
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type('!')
    await page.evaluate(() => { window.delaySave = true })
    await save.click()
    await page.waitForFunction(() => window.finishSave)
    assert.ok(await save.isDisabled(), 'Prevent duplicate saves during a write')
    await page.evaluate(() => { window.delaySave = false; window.finishSave() })
    await page.waitForFunction(() => window.writes.length === 2)
    assert.ok(await save.isDisabled())
    const savedEdits = ['# Local draft edited', '# Local draft edited!']
    assert.deepEqual(await page.evaluate(() => window.writes), savedEdits)
    await options.click()
    assert.equal(await menu.getByRole('menuitem', { name: 'Move up' }).count(), 0)
    assert.equal(await menu.getByRole('menuitem', { name: 'Hide section' }).count(), 0)
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    await page.keyboard.press('ControlOrMeta+,')
    await page.getByRole('heading', { name: 'Preferences' }).waitFor()
    assert.ok(await page.getByRole('switch', { name: 'Share note views' }).isDisabled())
    await button('Back to app').click()
    await editor.waitFor()
    await openTestFolder(page)
    await button('Nested.txt').locator('svg[data-symbol=file-text]').waitFor()
    await button('Local draft.md').locator('svg[data-symbol=file-text]').waitFor()
    await button('Actions for My folder').click()
    await checkActions(['New note', 'New folder', reveal, 'Copy path', 'Remove from sidebar'])
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    await button('Nested.txt').click({ button: 'right' })
    await checkActions(['Rename or move…', reveal, 'Copy path', 'Copy to workspace…'])
    await menu.getByRole('menuitem', { name: 'Copy path' }).click()
    await page.waitForFunction(() => window.copied === '/Documents/My folder/Nested.txt')
    await menu.waitFor({ state: 'hidden' })
    await button('Local file actions').click()
    await checkActions(['Find in note', 'Download', 'Add property', 'Save as…', 'Rename or move…', reveal, 'Copy path', 'Copy to workspace…'])
    await menu.getByRole('menuitem', { name: 'Copy to workspace…' }).click()
    const response = page.waitForResponse(res => res.url().endsWith('/uploads'))
    await button('Copy').click()
    const { created } = await (await response).json()
    assert.equal(created[0].kind, 'note')
    await page.waitForFunction(id => window.destination?.endsWith('/notes/' + id), created[0].id)
    const destination = await page.evaluate(() => window.destination)
    await button('Local draft.md').waitFor({ state: 'detached' })
    await button('My folder').waitFor()
    assert.deepEqual(await page.evaluate(() => window.writes), savedEdits)
    await localLabel.evaluate(target => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([''], 'Photo.png'))
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
    })
    const image = page.getByRole('img', { name: 'Photo.png' })
    await image.waitFor()
    await button('Photo.png').locator('svg[data-symbol=image-01]').waitFor()
    await verifyDetailsToggle(page, 'Local file actions')
    await page.locator('header time').click()
    await info.getByText('image/png').waitFor()
    await info.getByText('Created', { exact: true }).waitFor()
    await button('Close details').click()
    await info.waitFor({ state: 'hidden' })
    assert.equal(await save.count(), 0)
    assert.equal(await button('Close local file').count(), 0)
    await verifyScrollBorders(page, image.locator('..'))
    await page.evaluate(() => {
      window.finishRead = undefined
      window.previousHeader = document.querySelector('header')
    })
    await button('Nested.txt').click()
    await page.waitForFunction(() => window.finishRead)
    await page.getByText('Opening Nested.txt…', { exact: true }).waitFor()
    assert.ok(await image.isVisible())
    assert.equal(await page.locator('[data-slot=skeleton]').count(), 0)
    assert.equal(await button('Nested.txt').evaluate(el => getComputedStyle(el).opacity), '1')
    await page.evaluate(() => window.finishRead())
    await button('Save').waitFor()
    assert.ok(await page.evaluate(() => window.previousHeader === document.querySelector('header')))
    assert.equal(await page.getByRole('button', { name: /^Editor:/ }).count(), 0)
    await button('Actions for Photo.png').click()
    await menu.getByRole('menuitem', { name: 'Remove from sidebar' }).click()
    await button('Photo.png').waitFor({ state: 'detached' })
    await page.locator('header').getByText('Nested.txt', { exact: true }).waitFor()
    await page.evaluate(() => window.openLocal('openWith'))
    await page.getByText(/Couldn’t open Gone.md/).waitFor()
    await page.locator('header').getByText('Opened.markdown', { exact: true }).waitFor()
    await button('Editor: Visual').waitFor()
    await button('Local file actions').click()
    await menu.getByRole('menuitem', { name: reveal }).waitFor()
    await page.keyboard.press('Escape')
    await page.keyboard.press('ControlOrMeta+o')
    await page.locator('header').getByText('Local draft.md', { exact: true }).waitFor()
    assert.equal(await button('Back').count(), 0)
    assert.equal(await button('Forward').count(), 0)
    await button('Opened.markdown').click()
    await page.locator('header').getByText('Opened.markdown', { exact: true }).waitFor()
    await button('Local draft.md').click()
    await page.locator('header').getByText('Local draft.md', { exact: true }).waitFor()
    await button('User menu').click()
    await page.getByRole('menuitem', { name: 'Settings' }).click()
    await page.getByRole('heading', { name: 'Preferences' }).waitFor()
    await page.keyboard.press('ControlOrMeta+o')
    await page.locator('header').getByText('Local draft.md', { exact: true }).waitFor()
    // A session can end without closing the local document or changing servers.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('classy-controls', {
      detail: { screen: 'local', host: location.origin, dark: false, connected: false },
    })))
    await header.getByRole('button', { name: 'Local files', exact: true }).waitFor()
    await server.waitFor()
    assert.deepEqual(await positions(), connected)
    await checkLocalPicker(false)
    await button('User menu').click()
    await page.getByRole('menuitem', { name: 'Sign in' }).waitFor()
    assert.equal(await page.getByRole('menuitem', { name: 'Sign out' }).count(), 0)
    await page.keyboard.press('Escape')
    await page.locator('header').getByText('Local draft.md', { exact: true }).waitFor()
    // Hold the live session until the read-only snapshot is visible.
    const session = Promise.withResolvers()
    await page.route('**/api/collab/*/session', async route => {
      await session.promise
      await route.continue()
    }, { times: 1 })
    try {
      await page.goto(destination)
      await button('Local file actions').waitFor({ state: 'detached' })
      await page.locator('.cm-content[contenteditable="false"]').first().evaluate(el => { window.snapshotEditor = el })
    } finally {
      session.resolve()
    }
    await editor.waitFor()
    assert.ok(await editor.evaluate(el => el === window.snapshotEditor), 'Collaboration should use the existing editor')
    await verifyScrollBorders(page, page.locator('.cm-scroller').first())
    await verifyNoteDetails(page)
    await verifyDeviceSettings(page)
    assert.deepEqual(errors, [])
    console.log('Desktop-only local files, editing, folders, saves and workspace copy passed')
  } finally {
    await browser.close()
    rmSync(bundle, { recursive: true, force: true })
  }
}
