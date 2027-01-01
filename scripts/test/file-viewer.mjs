import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { firefox } from 'playwright-core'
import { signedInPage } from './offline.mjs'

// Sample a corner marker to verify page changes without flashing a full page of color.
export function pdf() {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>']
  for (const color of ['1 0 0', '0 0 1']) {
    const stream = `0.2 g 0 0 100 120 re f ${color} rg 0 116 4 4 re f`
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 120] /Resources << >> /Contents ' + (objects.length + 2) + ' 0 R >>',
      '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream')
  }
  let data = '%PDF-1.4\n'
  const offsets = objects.map((body, index) => {
    const offset = data.length
    data += (index + 1) + ' 0 obj\n' + body + '\nendobj\n'
    return String(offset).padStart(10, '0') + ' 00000 n \n'
  })
  return data + 'xref\n0 7\n0000000000 65535 f \n' + offsets.join('') +
    'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n' + data.length + '\n%%EOF'
}

export async function verifyFiles({ origin, workspace, handle, a, b, req }) {
  const base = 'workspaces/' + workspace
  await req(a, base + '/settings', { config: { files: { allowed: {
    audio: true, video: true, images: true, documents: true,
  } } } }, 'PATCH')
  const form = new FormData()
  // A silent PCM clip and a one-second solid-color WebM exercise real browser decoding.
  const wav = Buffer.alloc(16044)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(16000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  form.append('files', new Blob([readFileSync('test/fixtures/clip.webm')], { type: 'video/webm' }), 'Clip.webm')
  form.append('files', new Blob([wav], { type: 'audio/wav' }), 'Audio.wav')
  form.append('files', new Blob([pdf()], { type: 'application/pdf' }), 'Pages.pdf')
  form.append('files', new Blob([readFileSync('public/assets/email-logo.png')], { type: 'image/png' }), 'Picture.png')
  form.append('files', new Blob([readFileSync('public/assets/social-card.png')], { type: 'image/png' }), 'Wide.png')
  form.append('files', new Blob(['name,score\nA,3'], { type: 'text/csv' }), 'Data.csv')
  const response = await fetch(origin + '/api/' + base + '/uploads', {
    method: 'POST', headers: { cookie: a, origin }, body: form,
  })
  assert.equal(response.status, 200, await response.text())
  const note = (await req(a, base + '/notes', {}, 'POST', 201)).id
  const content = 'Files\n\n![[Audio.wav]]\n\n![[Clip.webm]]\n\n![[Picture.png]]\n\n![Alternate](Picture.png)\n\n![[Pages.pdf]]\n\n![[Data.csv]]\n\n[[Pages.pdf]]'
  await req(a, base + '/notes/' + note, { content }, 'PATCH')
  const browser = await firefox.launch()
  try {
    const page = await signedInPage(browser, origin, a)
    page.setDefaultTimeout(15000)
    await page.addInitScript(() => {
      // Reproduce the PDF renderer's import failure on macOS 15.2 WebKit.
      delete globalThis.Iterator
      Object.defineProperty(navigator, 'clipboard', { value: { async writeText(value) { window.copied = value } } })
    })
    const button = name => page.getByRole('button', { name, exact: true })
    const path = '/' + handle + '/notes/' + note
    // Cold-start on a file, then open the editor from the same workspace.
    const pdfId = (await req(a, base + '/entries')).files.find(file => file.name === 'Pages.pdf').id
    const pdfPath = '/' + handle + '/files/' + pdfId
    await page.goto(pdfPath)
    const viewer = page.getByRole('region', { name: 'File viewer' })
    await viewer.getByRole('heading', { name: 'Pages.pdf' }).waitFor()
    assert.equal(await page.locator('.cm-editor').count(), 0)
    const markDocument = () => page.evaluate(() => { window.viewerDocument = document })
    await markDocument()
    const sameDocument = () => page.evaluate(() => window.viewerDocument === document)
    await viewer.getByRole('button', { name: /^Updated / }).click()
    await button('Backlinks').click()
    await page.locator('[data-side="right"] a[href="' + path + '"]').click()
    await page.waitForURL('**' + path)
    assert.ok(await sameDocument(), 'Backlinks should use the router without replacing the document')
    await page.goBack()
    await viewer.getByRole('heading', { name: 'Pages.pdf' }).waitFor()
    assert.ok(await sameDocument(), 'Back to PDF must stay in the same document')
    const closeDetails = button('Close details panel')
    if (await closeDetails.isVisible()) await closeDetails.click()
    await page.locator(`[data-sidebar-tree-id="workspace"][data-sidebar-note-id="${note}"]`).click()
    await page.waitForURL('**' + path)
    // Wait for the live binding on the initial read-only editor.
    const editor = page.locator('.cm-content[contenteditable=true]').first()
    await editor.locator('canvas').waitFor()
    await page.locator('header:has-text("Share")').first().getByRole('button', { name: /^Updated / }).click()
    await button('Links').click()
    await page.locator('[data-side="right"] a[href="' + pdfPath + '"]').first().click()
    await viewer.getByRole('heading', { name: 'Pages.pdf' }).waitFor()
    assert.ok(await sameDocument(), 'Outgoing file links should stay in the workspace viewer')
    await page.goBack()
    await editor.locator('canvas').waitFor()
    if (await closeDetails.isVisible()) await closeDetails.click()
    const fileIcons = [
      ['Audio.wav', 'music-note-02'], ['Clip.webm', 'video-01'], ['Picture.png', 'image-01'],
      ['Pages.pdf', 'pdf-01'], ['Data.csv', 'sheet'],
    ]
    for (const [name, symbol] of fileIcons) {
      const row = page.locator(`[data-sidebar-file-id][title="${name}"]`).first()
      assert.equal(await row.locator('svg[data-symbol]').first().getAttribute('data-symbol'), symbol, name)
    }
    assert.ok(await page.locator('[data-slot="sidebar-inset"]').evaluate(el => {
      const box = el.getBoundingClientRect()
      return box.top === 0 && box.bottom === innerHeight && box.right === innerWidth &&
        getComputedStyle(el).borderRadius === '0px'
    }))
    const sidebarActions = page.locator('[data-side="left"] [data-slot="sidebar-header"]')
    const searchAction = sidebarActions.getByRole('button', { name: /^Search/ })
    const newNoteAction = sidebarActions.getByRole('button', { name: 'New note', exact: true })
    const actionStyle = el => {
      const style = getComputedStyle(el)
      return [style.height, style.backgroundColor, style.borderWidth, style.paddingLeft, style.boxShadow]
    }
    assert.deepEqual(await searchAction.evaluate(actionStyle), await newNoteAction.evaluate(actionStyle))
    await searchAction.locator('kbd').waitFor()
    const pixel = canvas => canvas.evaluate(el => Array.from(el.getContext('2d').getImageData(10, 10, 1, 1).data))
    assert.deepEqual(await pixel(editor.locator('canvas')), [255, 0, 0, 255])
    assert.deepEqual(await editor.locator('canvas').evaluate(el =>
      Array.from(el.getContext('2d').getImageData(el.width / 2, el.height / 2, 1, 1).data)), [51, 51, 51, 255])
    assert.equal(await editor.locator('.cm-wikilink-target').filter({hasText:'Pages.pdf'}).innerText(), 'Pages.pdf')
    const media = [['video', 'Clip.webm'], ['audio', 'Audio.wav']]
    const play = player => player.evaluate(async el => { el.muted = true; await el.play() })
    const openEmbed = async name => {
      await button('Open ' + name).click()
      await page.waitForURL('**/files/*')
      await viewer.getByRole('heading', { name }).waitFor()
      assert.equal(await page.getByRole('dialog').count(), 0)
    }
    const back = async () => {
      await page.goBack()
      await editor.locator('canvas').waitFor()
      assert.equal(new URL(page.url()).pathname, path)
    }
    async function checkHeader(header) {
      const viewport = page.viewportSize()
      for (const width of [320, 375, 768, 1280]) {
        await page.setViewportSize({width, height: 780})
        const mode = header.getByRole('button', { name: /^Editor: / })
        if (await header.getByRole('button', { name: 'Share', exact: true }).count()) {
          assert.equal(await mode.innerText(), '')
          assert.ok(await mode.evaluate(button => button.nextElementSibling?.hasAttribute('data-comments-menu')))
          assert.equal(await mode.locator('svg[data-symbol=code-xml]').count(), 1)
          for (const control of [mode, header.locator('[data-comments-menu]'), ...['Share', 'Note actions'].map(name => header.getByRole('button', { name, exact: true }))]) {
            const { offset, size, placement } = await control.evaluate(button => {
              const box = button.getBoundingClientRect()
              const icon = button.querySelector('svg').getBoundingClientRect()
              return { offset: icon.y + icon.height / 2 - box.y - box.height / 2, size: [icon.width, icon.height], placement: button.querySelector('svg').dataset.icon }
            })
            const labeled = (await control.innerText()).trim() === 'Share'
            assert.equal(placement, labeled ? 'inline-start' : undefined)
            assert.deepEqual(size, labeled ? [14, 14] : [16, 16])
            assert.ok(Math.abs(offset) < 0.5, `Icon offset at ${width}px was ${offset}px`)
          }
          if (width === 1280) {
            await header.getByRole('button',{name:/^Updated/}).waitFor()
            assert.doesNotMatch(await header.innerText(), /\d+ words/)
            const positions = await header.evaluate(root => {
              const text = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
              const labels = []
              for (let node = text.nextNode(); node; node = text.nextNode()) {
                if (!/^(Share|Updated\b|.*\.md$)/.test(node.textContent.trim())) continue
                const range = document.createRange()
                range.selectNodeContents(node)
                const box = range.getBoundingClientRect()
                if (box.height) labels.push({
                  center: box.top + box.height / 2,
                  size: getComputedStyle(node.parentElement).fontSize,
                  filename: node.parentElement.matches('h1'),
                })
              }
              return labels
            })
            assert.equal(positions.length, 3) // Filename, Share and Updated.
            for (const { size, filename } of positions) assert.equal(size, filename ? '14px' : '12.8px')
            const centers = positions.map(label => label.center)
            assert.ok(Math.max(...centers) - Math.min(...centers) <= 0.5, `Header text centers: ${centers}`)
          }
          if (width === 375) {
            await mode.click()
            await button('Editor: Markdown').waitFor()
            assert.equal(await mode.locator('svg[data-symbol=pen-line]').count(), 1)
            await mode.press('Enter')
            await button('Editor: Visual').waitFor()
          }
        }
        const layout = await header.locator('h1').evaluate(title => {
          const row = title.parentElement.parentElement
          const actions = row.lastElementChild
          const original = title.textContent
          title.textContent = 'Long title '.repeat(50)
          const box = title.getBoundingClientRect()
          const result = {
            fits: row.scrollWidth <= row.clientWidth && box.right <= actions.getBoundingClientRect().left + 1,
            truncated: box.width > 10 && title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === 'ellipsis',
          }
          title.textContent = original
          return result
        })
        assert.deepEqual(layout, {fits: true, truncated: true}, 'Header at ' + width)
      }
      await page.setViewportSize(viewport)
    }
    const filename = (await req(a, 'sync/files/' + note + '/head')).path
    assert.match(filename, /\.md$/)
    assert.equal(await page.locator('header:has-text("Share") h1').first().innerText(), filename)
    await checkHeader(page.locator('header:has-text("Share")').first())
    const share = page.locator('header button').filter({ hasText: /^Share$/ })
    assert.equal(await share.getAttribute('data-variant'), 'ghost')
    await share.locator('[data-symbol=users]').waitFor()
    await share.click()
    const shareWidth = await page.getByRole('dialog').evaluate(el => el.offsetWidth)
    assert.equal(shareWidth, 440)
    const permission = button('Restricted')
    assert.equal(await permission.getAttribute('data-variant'), 'ghost')
    await permission.hover()
    await page.waitForFunction(el => {
      const color = getComputedStyle(el).backgroundColor
      return color !== 'rgba(0, 0, 0, 0)' && color !== getComputedStyle(el.closest('[role=dialog]')).backgroundColor
    }, await permission.elementHandle())
    for (const [current, next, icon] of [['Restricted', 'Can view', 'internet'], ['Can view', 'Restricted', 'users']]) {
      await page.getByText('Anyone with the link', { exact: true }).locator('..').getByRole('button', { name: current }).click()
      const saved = page.waitForResponse(response => response.url().endsWith('/shares') && response.request().method() === 'PATCH')
      await page.getByRole('menuitemradio', { name: next }).click()
      assert.ok((await saved).ok())
      await share.locator('[data-symbol=' + icon + ']').waitFor()
    }
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
    await button('User menu').click()
    await page.getByRole('menuitem', { name: 'Help', exact: true }).click()
    const showKeys = page.getByRole('menuitem', { name: 'Keyboard shortcuts' })
    await showKeys.locator('kbd').waitFor()
    await showKeys.click()
    const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
    const shortcutSearch = shortcuts.getByLabel('Search shortcuts')
    await shortcutSearch.fill('no such shortcut')
    const missingShortcut = shortcuts.getByRole('status').getByText('No matching shortcuts')
    await missingShortcut.waitFor()
    assert.equal(await missingShortcut.evaluate(el => {
      const style = getComputedStyle(el)
      const description = el.closest('[role="dialog"]').querySelector('[data-slot="dialog-description"]')
      return style.color === getComputedStyle(description).color && style.fontWeight === '400' && style.textAlign === 'center'
    }), true)
    await shortcutSearch.fill('strike')
    await missingShortcut.waitFor({ state: 'hidden' })
    await shortcuts.getByText('Strikethrough').waitFor()
    assert.equal(await shortcuts.locator('kbd').count(), 1)
    await page.keyboard.press('Escape')
    await shortcuts.waitFor({ state: 'hidden' })
    await editor.focus()
    await page.keyboard.press('ControlOrMeta+/')
    await shortcuts.getByText('Toggle sidebar').waitFor()
    await shortcuts.getByText('Toggle details panel').waitFor()
    await page.keyboard.press('Escape')
    await shortcuts.waitFor({ state: 'hidden' })
    await page.keyboard.press('ControlOrMeta+Backslash')
    await page.locator('[data-side="left"][data-state="collapsed"]').first().waitFor({ state: 'attached' })
    await page.keyboard.press('ControlOrMeta+Backslash')
    await page.locator('[data-side="left"][data-state="expanded"]').first().waitFor()
    await editor.focus()
    await page.keyboard.press('ControlOrMeta+Shift+Backslash')
    await button('Close details panel').waitFor()
    await page.keyboard.press('ControlOrMeta+Shift+Backslash')
    await button('Close details panel').waitFor({ state: 'hidden' })
    await page.keyboard.press('ControlOrMeta+k')
    const palette = page.getByRole('dialog', { name: 'Search' })
    await palette.waitFor()
    const searchWidth = await palette.evaluate(el => el.offsetWidth)
    assert.equal(searchWidth, 464)
    const searchViewport = page.viewportSize()
    await page.setViewportSize({width:375, height:780})
    await page.waitForFunction(el => el.offsetWidth === 375 - 32, await palette.elementHandle())
    await page.setViewportSize(searchViewport)
    await page.waitForFunction(({el, width}) => el.offsetWidth === width, {el: await palette.elementHandle(), width: searchWidth})
    await page.keyboard.press('Escape')
    await palette.waitFor({ state: 'hidden' })
    await editor.locator('.cm-line').filter({ hasText: 'Files' }).first().dblclick()
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByLabel('Link destination', { exact: true }).waitFor()
    assert.equal(await palette.count(), 0)
    await page.keyboard.press('Escape')
    await page.keyboard.press('ArrowRight')
    await page.locator('header [data-comments-menu]').press('Enter')
    const noComments = page.getByText('No comments yet', { exact: true })
    await noComments.waitFor()
    assert.equal(await noComments.evaluate(el => getComputedStyle(el).color),
      await page.locator('header [data-comments-menu]').evaluate(el => getComputedStyle(el).color))
    await button('Close details panel').click()
    await button('Close details panel').waitFor({ state: 'hidden' })
    const noteHeader = await page.locator('header:has-text("Share")').first().boundingBox()
    for (const [kind, name] of media) {
      await play(editor.locator(kind))
      await openEmbed(name)
      await play(viewer.locator(kind))
      await back()
    }
    for (const name of ['Picture.png', 'Alternate']) {
      const image = editor.getByRole('img', { name, exact: true })
      await image.evaluate(img => img.decode())
      await image.hover()
      await assert.rejects(page.locator('.cm-mediaPreviewTooltip, .cm-linkPreviewTooltip').first()
        .waitFor({ state: 'attached', timeout: 700 }), { name: 'TimeoutError' }, name)
      assert.equal(await image.evaluate(img => Boolean(img.closest('button, a'))), false)
      await image.click()
      await image.waitFor()
      assert.equal(new URL(page.url()).pathname, path)
      assert.equal(await page.getByRole('dialog').count(), 0)
      assert.equal(page.context().pages().length, 1)
      await image.dblclick()
      await image.waitFor()
      assert.equal(new URL(page.url()).pathname, path)
      assert.doesNotMatch(await editor.innerText(), /!\[\[/)
      assert.doesNotMatch(await editor.innerText(), /!\[Alternate\]/)
    }
    const switchEditor = async label => {
      await page.getByRole('button', { name: /^Editor: / }).click()
      await button('Editor: ' + label).waitFor()
    }
    await editor.focus()
    await page.keyboard.press('ControlOrMeta+Shift+e')
    await button('Editor: Markdown').waitFor()
    await page.reload()
    await button('Editor: Markdown').waitFor()
    await editor.locator('.cm-line').filter({ hasText: '![[Picture.png]]' }).first().waitFor()
    await switchEditor('Visual')
    await editor.locator('img.cm-preview-image').first().waitFor()
    for (const label of ['Markdown', 'Visual']) {
      await switchEditor(label)
      await editor.locator('img.cm-preview-image').first().waitFor({ state: label === 'Markdown' ? 'hidden' : 'visible' })
      if (label === 'Markdown') {
        const line = editor.locator('.cm-line').filter({ hasText: '![[Picture.png]]' }).first()
        assert.equal(await line.innerText(), '![[Picture.png]]')
        assert.equal(await line.locator('.cm-wikilink-bracket').first().innerText(), '![[')
        await line.click()
        await page.keyboard.press('End')
        await page.keyboard.insertText(' ![[Pict')
        await page.getByRole('listbox', { name: 'Workspace links' }).getByRole('option').filter({ hasText: 'Picture.png' }).first().waitFor()
        await page.keyboard.press('Enter')
        assert.equal(await line.innerText(), '![[Picture.png]] ![[Picture.png]]')
        assert.deepEqual(await line.locator('.cm-wikilink-bracket').allTextContents(), ['![[', ']]', '![[', ']]'])
        await editor.locator('.cm-line').first().click()
      }
    }
    await markDocument()
    await button('Picture.png').click()
    await viewer.waitFor()
    const picture = viewer.getByRole('img', { name: 'Picture.png' })
    await picture.evaluate(img => img.decode())
    assert.deepEqual(await picture.evaluate(img => [img.width, img.height]), [84, 84])
    await button('Zoom in').click()
    await viewer.getByText('125%').waitFor()
    assert.deepEqual(await picture.evaluate(img => [img.width, img.height]), [105, 105])
    await button('Zoom out').click()
    await button('Zoom out').click()
    assert.deepEqual(await picture.evaluate(img => [img.width, img.height]), [63, 63])
    await button('Reset zoom').click()
    assert.deepEqual(await picture.evaluate(img => [img.width, img.height]), [84, 84])
    assert.equal(await button('Next page').count(), 0)
    assert.ok(await sameDocument(), 'Opening an image should preserve the workspace document')
    await back()
    const csv = editor.locator('.cm-file-embed').filter({hasText:'Data.csv'})
    await csv.hover()
    await csv.getByRole('button',{name:'Copy file link'}).click()
    const copiedFile = await page.evaluate(() => window.copied)
    await openEmbed('Data.csv')
    assert.equal(page.url(), copiedFile)
    await viewer.getByText('Preview unavailable').waitFor()
    await back()
    await openEmbed('Pages.pdf')
    const header = viewer.locator('header')
    assert.doesNotMatch(await header.innerText(), /\b[\d.]+\s*(?:B|KB|MB|GB)\b/i)
    assert.deepEqual(await header.boundingBox(), noteHeader)
    assert.equal(await header.locator('h1').evaluate(el => getComputedStyle(el).fontWeight), '500')
    await checkHeader(header)
    const border = () => header.evaluate(el => getComputedStyle(el).borderBottomWidth)
    assert.equal(await border(), '0px')
    await button('Zoom in').click()
    await viewer.getByText('125%').waitFor()
    await button('Reset zoom').click()
    await button('Next page').click()
    const updated = header.getByRole('button', { name: /^Updated / })
    await updated.click()
    const details = page.getByRole('group', { name: 'File details' })
    await details.getByText('application/pdf').waitFor()
    await details.getByText(new RegExp(pdf().length + '\\s*B', 'i')).waitFor()
    const sidebar = page.locator('[data-slot="sidebar-container"][data-side="right"]')
    assert.equal(await page.getByRole('button', { name: /^Editor: / }).count(), 0)
    const backlinksTab = sidebar.getByRole('button', { name: 'Backlinks' })
    assert.equal(await backlinksTab.evaluate(el => el.previousElementSibling?.getAttribute('aria-label')), 'File details')
    await backlinksTab.click()
    const source = sidebar.locator('a[href="' + path + '"]')
    await source.first().waitFor()
    assert.equal(await source.count(), 1)
    await updated.click()
    await details.getByText('Updated', { exact: true }).waitFor()
    await details.getByText('application/pdf').waitFor()
    const color = el => el.evaluate(node => getComputedStyle(node).color)
    assert.equal(await color(details.getByText('application/pdf')), await color(header))
    assert.equal(await sidebar.locator('[data-slot=sidebar-inner]').evaluate(el => getComputedStyle(el).backgroundColor),
      await header.evaluate(el => getComputedStyle(el).backgroundColor))
    const panelBox = await sidebar.boundingBox()
    const headerBox = await header.boundingBox()
    assert.equal(panelBox.y, headerBox.y)
    assert.equal(panelBox.x, headerBox.x + headerBox.width)
    await button('Close details panel').click()
    await button('Close details panel').waitFor({ state: 'hidden' })
    const canvas = viewer.locator('canvas')
    await canvas.waitFor()
    assert.deepEqual(await pixel(canvas), [0, 0, 255, 255])
    await canvas.evaluate(el => { el.parentElement.scrollTop = 100 })
    await page.waitForFunction(() => document.querySelector('header:has(h1)')?.classList.contains('border-b'))
    await back()
    await button('Pages.pdf').click()
    await page.waitForURL('**/files/*')
    await viewer.locator('canvas').waitFor()
    assert.equal(page.context().pages().length, 1)
    assert.equal(await viewer.getByRole('link', { name: 'Open in new tab' }).count(), 0)
    assert.equal(await button('Copy link').count(), 0)
    assert.equal(await header.getByRole('link', { name: 'Download' }).count(), 0)
    const fileActions = header.getByRole('button', { name: 'File actions' })
    const fileMenu = page.getByRole('menu', { name: 'File actions' })
    await fileActions.click()
    assert.deepEqual(await fileMenu.getByRole('menuitem').allTextContents(), ['Copy link', 'Download'])
    assert.equal(await fileMenu.locator('svg').count(), 0)
    assert.equal(await button('Share').count(), 0)
    await fileMenu.getByRole('menuitem', { name: 'Copy link' }).click()
    await fileMenu.waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => window.copied), page.url())
    assert.equal(page.context().pages().length, 1)
    await fileActions.click()
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      fileMenu.getByRole('menuitem', { name: 'Download' }).click(),
    ])
    assert.equal(download.suggestedFilename(), 'Pages.pdf')
    await page.reload()
    await viewer.locator('canvas').waitFor()
    for (const [kind, name] of media) {
      await button(name).click()
      await play(viewer.locator(kind))
    }
    // Cached images can finish between Playwright calls. Record the pending state when it mounts.
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const status = document.querySelector('[role="status"][aria-label="Loading Wide.png"]')
        if (!status) return
        window.previewLoading = [!!status.querySelector('svg.animate-spin'), status.textContent]
        observer.disconnect()
      })
      observer.observe(document.body, { childList: true, subtree: true })
    })
    await button('Wide.png').click()
    const wide = viewer.getByRole('img', { name: 'Wide.png' })
    await wide.evaluate(img => img.decode())
    assert.deepEqual(await page.evaluate(() => window.previewLoading), [true, 'Loading preview…'])
    assert.equal(await viewer.getByRole('status', { name: 'Loading Wide.png' }).count(), 0)
    const originalSize = page.viewportSize()
    for (const [width, height] of [[375, 780], [1180, 360]]) {
      await page.setViewportSize({ width, height })
      const fit = await wide.evaluate(img => {
        const frame = img.parentElement
        const style = getComputedStyle(frame)
        const w = frame.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        const h = frame.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
        const scale = Math.min(1, w / img.naturalWidth, h / img.naturalHeight)
        return Math.abs(img.width - img.naturalWidth * scale) <= 1 &&
          Math.abs(img.height - img.naturalHeight * scale) <= 1 &&
          frame.scrollWidth === frame.clientWidth && frame.scrollHeight === frame.clientHeight
      })
      assert.ok(fit, 'Image fits at ' + width + 'x' + height)
      const fitted = await wide.boundingBox()
      await button('Zoom in').click()
      const enlarged = await wide.boundingBox()
      assert.ok(Math.abs(fitted.width * 1.25 - enlarged.width) < 1)
      assert.ok(Math.abs(fitted.height * 1.25 - enlarged.height) < 1)
      assert.ok(await wide.evaluate(img => {
        const frame = img.parentElement
        return frame.scrollWidth > frame.clientWidth || frame.scrollHeight > frame.clientHeight
      }))
      await button('Reset zoom').click()
    }
    await page.setViewportSize(originalSize)
    const wideUrl = page.url()
    const widePath = base + '/files/' + wideUrl.split('/').pop()
    await req(a, widePath, { trashed: true }, 'PATCH', 204)
    await page.goto('/' + handle + '/trash')
    await page.getByRole('link', { name: 'Wide.png', exact: true }).click()
    await page.waitForURL(wideUrl)
    await wide.evaluate(img => img.decode())
    assert.ok((await wide.getAttribute('src')).endsWith('?trash=1'))
    await button('Restore').click()
    await header.getByRole('heading', { name: 'Wide.png' }).waitFor()
    await button('Data.csv').click()
    await viewer.getByText('Preview unavailable').waitFor()
    const saved = await req(a, 'sync/files/' + note + '/head')
    assert.equal(saved.text, content.replace('![[Picture.png]]', '![[Picture.png]] ![[Picture.png]]'))
    const folder = (await req(a, base + '/folders', {}, 'POST', 201)).id
    await req(a, base + '/folders/' + folder, { name: 'Reports' }, 'PATCH')
    const csvPath = base + '/files/' + page.url().split('/').pop()
    await req(b, csvPath + '/refs', undefined, 'GET', 404)
    await req(a, csvPath, { parentFolderId: folder }, 'PATCH')
    await req(a, base + '/folders/' + folder + '/shares', { email: 'bob@classy.test', accessLevel: 'view' }, 'PUT')
    assert.deepEqual((await req(b, csvPath + '/refs')).backlinks, [])
    assert.deepEqual((await req(a, csvPath + '/refs')).backlinks.map(item => item.note.id), [note])
    await page.reload()
    const folderLabel = header.getByText('Reports', { exact: true })
    await folderLabel.waitFor()
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme })
      await page.waitForFunction(dark => document.documentElement.classList.contains('dark') === dark, colorScheme === 'dark')
      assert.equal(await color(header.locator('h1')), await color(folderLabel))
    }
    await button('Open details').click()
    await details.getByText(/ \/ Reports$/).waitFor()
    await button('Close details').click()
    await button('Close details panel').waitFor({ state: 'hidden' })
    await page.setViewportSize({ width: 375, height: 720 })
    await fileActions.click()
    await fileMenu.getByRole('menuitem', { name: 'Copy link' }).click()
    await fileMenu.waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => window.copied), page.url())
    assert.equal(await page.getByRole('dialog').count(), 0)
    await button('Open details').click()
    await details.getByText('text/csv').waitFor()
    await page.keyboard.press('Escape')
    assert.ok(await viewer.evaluate(el => el.scrollWidth <= el.clientWidth))
    const csvUrl = page.url()
    await req(a, csvPath, { trashed: true }, 'PATCH', 204)
    await page.goto('/' + handle + '/trash')
    const trashedCsv = page.getByRole('link', { name: /Reports \/ Data.csv/ })
    await trashedCsv.locator('svg[data-symbol=sheet]').waitFor()
    await trashedCsv.click()
    await page.waitForURL(csvUrl)
    await viewer.getByText(/text\/csv/).waitFor()
    assert.ok(await fileActions.isDisabled())
    await page.reload()
    await button('Restore').click()
    await viewer.getByRole('heading', { name: 'Data.csv' }).waitFor()
    await page.goto('/' + handle + '/files/missing')
    await viewer.getByRole('heading', { name: 'File unavailable' }).waitFor()
    assert.equal(await fileActions.count(), 0)
    await page.setViewportSize({ width: 1180, height: 800 })
    const checklist = (await req(a, base + '/notes', {}, 'POST', 201)).id
    await req(a, base + '/notes/' + checklist, { content: '# Tasks\n\n- [ ] Pending\n- [x] Done' }, 'PATCH')
    await page.goto('/' + handle + '/notes/' + checklist)
    await page.waitForFunction(() => {
      const heading = document.querySelector('.cm-content .cm-preview-h1')
      if (!heading) return false
      const style = getComputedStyle(heading)
      return style.fontWeight === '600' && style.fontFamily.startsWith('"Inter Variable"')
    })
    const weights = await page.evaluate(async () => {
      const faces = await document.fonts.load('600 16px "Inter Variable"', 'Tasks')
      return faces.map(face => face.weight)
    })
    assert.ok(weights.includes('100 900'))
    const tasks = editor.locator('.cm-task-marker input')
    await tasks.nth(1).waitFor()
    const offsets = await tasks.evaluateAll(inputs => inputs.map(input => {
      const row = input.closest('.cm-line').getBoundingClientRect()
      const box = input.getBoundingClientRect()
      return box.y + box.height / 2 - (row.y + row.height / 2)
    }))
    assert.equal(offsets.length, 2)
    assert.ok(offsets.every(offset => Math.abs(offset) <= 1), JSON.stringify(offsets))

    const visual = (await req(a, base + '/notes', {}, 'POST', 201)).id
    await req(a, base + '/notes/' + visual, { content: 'Visual\n\n[[Pages.pdf]]\n\n[Document](Pages.pdf)\n\nEnd' }, 'PATCH')
    const visualPath = '/' + handle + '/notes/' + visual
    await page.goto(visualPath)
    const field = page.getByLabel('Link destination', {exact:true})
    const selectPart = async (line, steps) => {
      await line.click()
      await page.keyboard.press('Home')
      for (let i = 0; i < steps; i++) await page.keyboard.press('ArrowRight')
      await page.keyboard.press('Shift+ArrowRight')
      await page.keyboard.press('Shift+ArrowRight')
      await field.waitFor()
      assert.equal(await page.evaluate(() => window.getSelection().toString().length), 2)
    }
    await page.route('**/api/preview?**', route => route.fulfill({ json: { title: 'Document' } }))
    const card = page.locator('.cm-linkPreviewTooltip, .cm-mediaPreviewTooltip').first()
    const checkPreview = async target => {
      const hover = async () => {
        await page.mouse.move(1, 1)
        await target.hover()
      }
      await target.click()
      await page.keyboard.press('Home')
      await page.keyboard.press('ArrowRight')
      await hover()
      await card.waitFor()
      await page.keyboard.press('Shift+ArrowRight')
      await field.waitFor()
      await card.waitFor({ state: 'detached' })
      await hover()
      await assert.rejects(card.waitFor({ state: 'attached', timeout: 650 }), { name: 'TimeoutError' })
      await page.keyboard.press('ArrowRight')
      await field.waitFor({ state: 'hidden' })
      await hover()
      await card.waitFor()
      const scroller = page.locator('.cm-scroller').first()
      await scroller.evaluate(el => {
        el.querySelector('.cm-content').style.minHeight = '180vh'
        el.scrollTop += 32
      })
      await card.waitFor({ state: 'detached' })
      await page.mouse.move(1, 1)
      await scroller.evaluate(el => {
        el.scrollTop = 0
        el.querySelector('.cm-content').style.minHeight = ''
      })
    }
    const wiki = editor.locator('.cm-wikilink-target')
    await checkPreview(wiki)
    await selectPart(wiki, 2)
    assert.equal(await field.inputValue(), 'Pages.pdf')
    await field.fill('Picture.png')
    await page.getByRole('option', { name: /Picture.png/ }).first().waitFor()
    await field.press('Escape')
    await page.getByRole('option', { name: /Picture.png/ }).first().waitFor({state:'detached'})
    assert.equal(await field.inputValue(), 'Picture.png')
    await button('Set link').click()
    await page.keyboard.press('ArrowRight')
    await selectPart(wiki, 2)
    assert.equal(await field.inputValue(), 'Picture.png')
    await button('Unlink').click()
    await wiki.waitFor({state:'detached'})
    const link = editor.locator('.cm-preview-link')
    await checkPreview(link)
    await selectPart(link, 2)
    assert.equal(await field.inputValue(), 'Pages.pdf')
    for (const theme of ['light', 'dark']) {
      await page.emulateMedia({colorScheme:theme})
      await page.waitForFunction(dark => document.documentElement.classList.contains('dark') === dark,theme==='dark')
      for (const control of [field,button('Set link').locator('svg'),button('Unlink').locator('svg')]) {
        await page.waitForFunction(node => getComputedStyle(node).color === getComputedStyle(
          node.closest('.cm-editorBubbleMenu').firstElementChild.firstElementChild
        ).color, await control.elementHandle())
      }
    }
    await field.fill('https://example.test/docs')
    await field.press('Enter')
    await page.keyboard.press('ArrowRight')
    await switchEditor('Markdown')
    await selectPart(editor.locator('.cm-line').filter({hasText:'[Document]('}), 16)
    assert.equal(await field.inputValue(), 'https://example.test/docs')
    await button('Unlink').click()
    await editor.getByText('Document',{exact:true}).waitFor()
    await switchEditor('Visual')
    await link.waitFor({state:'detached'})
    await editor.locator('.cm-line').last().click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('/image')
    const imageCommand = page.locator('.cm-slashMenuItem').first()
    assert.equal(await imageCommand.locator('svg').first().getAttribute('data-symbol'), 'image-01')
    await imageCommand.click()
    const picker = page.getByRole('dialog',{name:/Insert image|Replace image|Edit alt text/})
    const scrollPicker = async () => {
      const scroller = page.locator('.cm-scroller').first()
      await scroller.evaluate(el => { el.querySelector('.cm-content').style.minHeight = '180vh' })
      await picker.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
      const before = (await picker.boundingBox()).y
      const distance = await scroller.evaluate(el => {
        const start = el.scrollTop
        el.scrollTop += 48
        return el.scrollTop - start
      })
      assert.equal(distance,48)
      await page.waitForFunction(({ el, target }) => Math.abs(el.getBoundingClientRect().top - target) <= 1,
        {el: await picker.elementHandle(), target: before - distance})
      await scroller.evaluate(el => { el.scrollTop += 500 })
      await picker.waitFor({state:'hidden'})
      await scroller.evaluate(el => { el.scrollTop -= 548; el.querySelector('.cm-content').style.minHeight = '' })
      await picker.waitFor({state:'visible'})
    }
    await picker.waitFor()
    assert.equal(await picker.getByLabel('Alt text',{exact:true}).count(),0)
    await scrollPicker()
    await picker.getByRole('tab',{name:'Workspace'}).click()
    await picker.locator('[data-slot=input-group] svg[data-symbol=search-01]').waitFor()
    const searchImages = picker.getByRole('combobox')
    await page.waitForFunction(input => input === document.activeElement, await searchImages.elementHandle())
    const inputBounds = await searchImages.boundingBox()
    const firstImage = await picker.getByRole('option').first().boundingBox()
    assert.ok(firstImage.y >= inputBounds.y + inputBounds.height)
    await page.keyboard.type('missing')
    await picker.getByText('No matching images').waitFor()
    await picker.getByRole('combobox').fill('Picture')
    const choice = picker.getByRole('option',{name:'Picture.png'})
    assert.equal(await picker.getByRole('button',{name:/Insert image|Cancel|alt text/i}).count(),0)
    assert.equal(await choice.locator('img').evaluate(el => getComputedStyle(el).objectFit),'cover')
    assert.equal(await picker.getByRole('listbox').evaluate(el => getComputedStyle(el).overflowY),'auto')
    await choice.click()
    await picker.waitFor({state:'detached'})
    const embed = editor.locator('.cm-image-embed')
    const imageElement = embed.locator('img')
    const tallImage = await page.addStyleTag({content: '.cm-image-embed img {height:70vh;width:100%}'})
    await imageElement.evaluate(el => el.scrollIntoView({block:'center'}))
    await embed.hover()
    const imageOptions = button('Image options')
    await imageOptions.waitFor()
    assert.equal(await embed.getAttribute('aria-pressed'), 'false')
    const checkImageMenu = () => page.waitForFunction(() => {
      const image = document.querySelector('.cm-image-embed img').getBoundingClientRect()
      const menu = document.querySelector('.cm-editorBubbleMenu')?.getBoundingClientRect()
      return menu && Math.abs(menu.top - image.top - 6) <= 1 && Math.abs(image.right - menu.right - 6) <= 1
    })
    await checkImageMenu()
    await page.mouse.move(1, 1)
    await imageOptions.waitFor({state:'hidden'})
    await embed.hover()
    await checkImageMenu()
    const toolbar = imageOptions.locator('..')
    const stableBox = async locator => locator.evaluate(async el => {
      await Promise.all(el.closest('.cm-editorBubbleMenu').getAnimations({subtree:true}).map(animation => animation.finished))
      const { x, y, width, height } = el.getBoundingClientRect()
      return { x, y, width, height }
    })
    const toolsBox = await stableBox(toolbar)
    for (const action of ['Edit alt text', 'Link', 'Edit alt text']) {
      await button(action).click()
      const input = action === 'Link' ? field : page.getByRole('textbox',{name:'Alt text'})
      await input.waitFor()
      const row = await stableBox(toolbar.locator('xpath=following-sibling::*[1]'))
      assert.deepEqual(await stableBox(toolbar), toolsBox)
      assert.equal(row.x, toolsBox.x)
      assert.equal(row.width, toolsBox.width)
      assert.ok(row.y > toolsBox.y + toolsBox.height)
    }
    assert.equal(await embed.getAttribute('aria-pressed'), 'true')
    await page.getByRole('textbox',{name:'Alt text'}).press('Escape')
    await page.mouse.move(1, 1)
    await checkImageMenu()
    await tallImage.evaluate(el => el.remove())
    const checkScroll = async selector => {
      // Measure in the same JS task, before a scroll listener or frame can reposition the menu.
      const movement = await page.locator(selector).evaluate(menu => {
        const scroller = document.querySelector('.cm-scroller')
        const content = scroller.querySelector('.cm-content')
        const minHeight = content.style.minHeight
        content.style.minHeight = '180vh'
        const start = scroller.scrollTop
        const before = menu.getBoundingClientRect().top
        scroller.scrollTop += 32
        const delta = before - menu.getBoundingClientRect().top
        scroller.scrollTop = start
        content.style.minHeight = minHeight
        return delta
      })
      assert.equal(movement, 32, selector)
    }
    await checkScroll('.cm-editorBubbleMenu')
    assert.equal(await embed.locator('img').evaluate(el => getComputedStyle(el).outlineStyle), 'solid')
    assert.ok(await imageElement.evaluate(el => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--editor-caret)'
      el.parentElement.append(probe)
      const matches = getComputedStyle(el).outlineColor === getComputedStyle(probe).color
      probe.remove()
      return matches
    }))
    const caretVisibility = () => page.locator('.cm-cursorLayer').first().evaluate(el => getComputedStyle(el).visibility)
    assert.equal(await caretVisibility(),'hidden')
    await embed.click()
    await button('Comment').click()
    const composer = page.getByPlaceholder('Add a comment...')
    await composer.waitFor()
    await checkScroll('.cm-commentPopover')
    await composer.fill('Unsent image comment')
    await editor.locator('.cm-line').first().click()
    await composer.waitFor({ state: 'hidden' })
    await embed.click()
    await button('Comment').click()
    assert.equal(await composer.inputValue(), 'Unsent image comment')
    await composer.press('Escape')
    assert.equal(await composer.inputValue(), '')
    await composer.press('Escape')
    await editor.locator('.cm-line').first().click()
    await embed.click()
    await button('Link').click()
    const imageUrl = 'https://example.test/images/a-long-destination-that-overflows-the-field'
    await field.fill(imageUrl)
    await field.press('Enter')
    await embed.click()
    await button('Link').click()
    await page.waitForFunction(el => document.activeElement === el && el.selectionEnd === el.value.length,
      await field.elementHandle())
    assert.equal(await field.inputValue(), imageUrl)
    assert.equal(await field.evaluate(el => el.scrollLeft), 0)
    await button('Unlink').click()
    await embed.click()
    const altButton = button('Edit alt text')
    assert.equal(await altButton.innerText(), 'ALT')
    assert.equal(await altButton.locator('span').evaluate(el => getComputedStyle(el).fontSize), '10px')
    const buttonStyle = el => {
      const button = getComputedStyle(el)
      const glyph = getComputedStyle(el.firstElementChild)
      return [button.width, button.height, glyph.width, glyph.height, button.color]
    }
    assert.deepEqual(await altButton.evaluate(buttonStyle), await button('Link').evaluate(buttonStyle))
    await altButton.click()
    const alt = page.locator('.cm-editorBubbleMenu').getByRole('textbox', {name:'Alt text'})
    assert.ok(await alt.evaluate(el => {
      const row = el.parentElement
      const tools = row.previousElementSibling
      const link = tools.querySelector('[aria-label="Link"]')
      return row.offsetWidth === tools.offsetWidth && link.nextElementSibling.getAttribute('aria-label') === 'Edit alt text'
    }))
    await alt.fill('Discard this')
    await alt.press('Escape')
    await alt.waitFor({state:'hidden'})
    await altButton.click()
    assert.notEqual(await alt.inputValue(), 'Discard this')
    await alt.fill('Project logo')
    await alt.press('Enter')
    await embed.getByAltText('Project logo').waitFor()
    assert.equal(await embed.getAttribute('aria-pressed'), 'true')
    await button('Image options').click()
    assert.equal(await page.getByRole('menuitem',{name:'Replace image'}).count(), 0)
    const downloadItem = page.getByRole('menuitem', { name: 'Download', exact: true })
    const [originalImage] = await Promise.all([page.waitForEvent('download'), downloadItem.click()])
    await downloadItem.waitFor({ state: 'detached' })
    assert.equal(originalImage.suggestedFilename(), 'Picture.png')
    assert.deepEqual(readFileSync(await originalImage.path()),readFileSync('public/assets/email-logo.png'))
    await button('Image options').click()
    await page.getByRole('menuitem',{name:'Open image'}).click()
    await page.waitForURL('**/files/*')
    await viewer.getByRole('img').evaluate(img=>img.decode())
    // Keep the snapshot on screen until we've verified it cannot accept edits.
    const session = Promise.withResolvers()
    await page.route('**/api/collab/'+visual+'/session', async route => {
      await session.promise
      await route.continue()
    }, {times:1})
    try {
      await page.goBack()
      await page.waitForURL('**/notes/'+visual)
      const preview = page.locator('.cm-content').first()
      await preview.waitFor()
      assert.equal(await preview.getAttribute('contenteditable'), 'false')
    } finally {
      session.resolve()
    }
    const stored = (await req(a,'sync/files/'+visual+'/head')).text
    assert.match(stored,/Picture\.png\n\nDocument\n\nEnd\n!\[\[Picture\.png\|Project logo\]\]/)
    const restoredImage = editor.getByAltText('Project logo')
    await restoredImage.evaluate(img => img.decode())
    await restoredImage.click()
    await button('Image options').waitFor()
    await page.keyboard.press('Delete')
    await embed.waitFor({state:'detached'})
    await page.keyboard.press('ControlOrMeta+z')
    await embed.focus()
    await page.keyboard.press('Enter')
    await button('Image options').waitFor()
    await page.keyboard.press('Backspace')
    await embed.waitFor({state:'detached'})
    assert.equal(await caretVisibility(),'visible')
    await editor.locator('.cm-line').last().click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('/image')
    await page.locator('.cm-slashMenuItem').first().click()
    const browse = picker.getByRole('button',{name:'Upload files'})
    assert.equal(await browse.evaluate(el => getComputedStyle(el).borderTopStyle), 'dashed')
    assert.equal(await browse.evaluate(el => getComputedStyle(el).flexDirection), 'row')
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      browse.click({position:{x:10,y:10}}),
    ])
    await chooser.setFiles([])
    await browse.evaluate((el, bytes) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([new Uint8Array(bytes)],'New.png',{type:'image/png'}))
      el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer}))
    }, Array.from(readFileSync('public/assets/email-logo.png')))
    await picker.waitFor({state:'detached'})
    await embed.waitFor()
    await button('New.png').waitFor()
    await editor.locator('.cm-line').last().click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('```')
    const block = editor.locator('.cm-code-block')
    const language = button('Code language, Plain text')
    await page.mouse.move(1, 1)
    await page.waitForFunction(el => getComputedStyle(el).opacity === '1', await language.elementHandle())
    assert.equal(await page.getByRole('combobox').count(), 0)
    await page.keyboard.type('hello')
    assert.equal(await block.locator('.cm-line').nth(1).innerText(), 'hello')
    await page.keyboard.press('Shift+Home')
    await page.locator('.cm-editor.cm-focused .cm-selectionBackground').first().waitFor()
    const screenshot = await block.screenshot()
    const blueSelection = await page.evaluate(async png => {
      const image = new Image()
      image.src = 'data:image/png;base64,' + png
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const ctx = canvas.getContext('2d')
      ctx.drawImage(image, 0, 0)
      const { data } = ctx.getImageData(0, 0, image.width, image.height)
      // The plain text fixture has no syntax colors. Only selection should tint it blue.
      let count = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 2] - data[i] > 15) count++
      }
      return count
    }, screenshot.toString('base64'))
    assert.ok(blueSelection > 100, 'Code selection should be visible through the block background')
    await page.keyboard.press('Backspace')
    await editor.locator('.cm-line').first().click()
    await page.waitForFunction(el => getComputedStyle(el).opacity === '0', await language.elementHandle())
    await block.locator('.cm-line').nth(1).hover()
    await page.waitForFunction(el => getComputedStyle(el).opacity === '1', await language.elementHandle())
    const box = await block.boundingBox()
    const control = await language.boundingBox()
    assert.ok(Math.abs(box.x + box.width - control.x - control.width) <= 6)
    assert.ok(Math.abs(control.y - box.y) <= 6)
    await language.click()
    const search = page.getByRole('combobox')
    await search.waitFor()
    await page.mouse.move(1, 1)
    assert.equal(await language.getAttribute('aria-expanded'), 'true')
    assert.ok(await search.evaluate(input => {
      const row = input.closest('[data-slot="input-group"]')
      const popup = row.closest('[role="dialog"]').getBoundingClientRect()
      const field = row.getBoundingClientRect()
      const style = getComputedStyle(row)
      return parseFloat(style.borderRadius) > 0 && parseFloat(style.borderLeftWidth) > 0 &&
        field.left > popup.left && field.right < popup.right && row.querySelector('svg') !== null
    }))
    await search.press('Escape')
    await search.waitFor({ state: 'hidden' })
    await page.waitForFunction(el => document.activeElement === el, await language.elementHandle())
    await page.keyboard.press('ArrowDown')
    await search.waitFor()
    const highlighted = page.locator('[role=option][data-highlighted]')
    await search.press('ArrowDown')
    const first = await highlighted.innerText()
    await search.press('ArrowDown')
    assert.notEqual(await highlighted.innerText(), first)
    await search.press('ArrowUp')
    assert.equal(await highlighted.innerText(), first)
    assert.equal(await search.evaluate(el => getComputedStyle(el).boxShadow), 'none')
    await page.getByRole('combobox').fill('html')
    await page.getByRole('option', {name:'HTML',exact:true}).waitFor()
    await search.press('Enter')
    await button('Code language, HTML').waitFor()
    await page.keyboard.insertText('<h2 id="title">Hello</h2>')
    const spacing = await block.evaluate(el => {
      const line = el.querySelector('.cm-line:not(.cm-fenced-code-fence)')
      const style = getComputedStyle(line)
      const em = parseFloat(style.fontSize)
      const outer = el.getBoundingClientRect()
      const inner = line.getBoundingClientRect()
      return [inner.top - outer.top, parseFloat(style.paddingRight), outer.bottom - inner.bottom,
        parseFloat(style.paddingLeft), parseFloat(style.lineHeight)].map(px => px / em)
    })
    assert.deepEqual(spacing, [0.75, 1, 0.75, 1, 1.5])
    const tag = editor.locator('.tok-keyword').filter({hasText:'h2'}).first()
    const attribute = editor.locator('.tok-property').filter({hasText:'id'}).first()
    assert.notEqual(await color(tag), await color(attribute))
    assert.notEqual(await color(tag), await color(editor))
    assert.equal(await block.evaluate(node=>parseFloat(getComputedStyle(node).borderTopLeftRadius)>0),true)
    await block.hover()
    await button('Code language, HTML').click()
    await page.getByRole('option', {name:'HTML',exact:true,selected:true}).waitFor()
    await page.waitForFunction(item => {
      const box = item.getBoundingClientRect()
      const list = item.closest('[role="listbox"]').getBoundingClientRect()
      return box.top >= list.top && box.bottom <= list.bottom
    }, await page.getByRole('option',{name:'HTML',exact:true,selected:true}).elementHandle())
    await search.fill('plain')
    await page.getByRole('option',{name:'Plain text',exact:true}).click()
    await button('Code language, Plain text').waitFor()
    await tag.waitFor({state:'detached'})
    assert.ok((await editor.innerText()).includes('<h2 id="title">Hello</h2>'))
    const attachments = (await req(a, base + '/notes', {}, 'POST', 201)).id
    await req(a, base + '/notes/' + attachments, {
      content: '<p>Example</p>\n```\n\n```yml\na: b\n```\n\nsdfdsfdsfds dfds fds [fdsfd](https://google.com) fdsfsf\n\nEnd',
    }, 'PATCH')
    await page.goto('/' + handle + '/notes/' + attachments)
    await selectPart(editor.locator('.cm-line').filter({hasText:'dfds fds'}), 23)
    assert.equal(await field.inputValue(), 'https://google.com')
    await page.keyboard.press('ArrowRight')
    await editor.locator('.cm-line').last().click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    const filePicker = page.getByRole('dialog',{name:'Insert file'})
    const openFiles = async () => {
      await page.keyboard.type('/file')
      await page.locator('.cm-slashMenuItem').first().click()
      await filePicker.waitFor()
    }
    await openFiles()
    await filePicker.getByRole('tab',{name:'Workspace'}).click()
    const searchFiles = filePicker.getByRole('combobox',{name:'Search files'})
    for (const [name, symbol] of fileIcons) {
      await filePicker.getByRole('option', { name }).locator(`svg[data-symbol="${symbol}"]`).waitFor()
    }
    assert.ok(await searchFiles.evaluate(el => document.activeElement === el))
    const selectedFile = filePicker.getByRole('option',{selected:true})
    const firstFile = await selectedFile.innerText()
    await searchFiles.press('ArrowDown')
    assert.notEqual(await selectedFile.innerText(),firstFile)
    await searchFiles.press('ArrowUp')
    assert.equal(await selectedFile.innerText(),firstFile)
    await searchFiles.fill('nothing-matches-this')
    await filePicker.getByText('No matching files').waitFor()
    await searchFiles.fill('pages')
    await filePicker.getByRole('option',{name:'Pages.pdf',selected:true}).waitFor()
    await searchFiles.press('Enter')
    await editor.locator('.cm-wikilink-target').filter({hasText:'Pages.pdf'}).waitFor()
    await openFiles()
    const [files] = await Promise.all([
      page.waitForEvent('filechooser'),
      filePicker.getByRole('button',{name:'Upload files'}).click(),
    ])
    assert.ok(files.isMultiple())
    await files.setFiles(['One.txt','Two.txt'].map(name => ({name,mimeType:'text/plain',buffer:Buffer.from(name)})))
    await filePicker.waitFor({state:'detached'})
    for (const name of ['One.txt','Two.txt']) {
      await editor.locator('.cm-wikilink-target').filter({hasText:name}).waitFor()
    }
    const previews = (await req(a, base + '/notes', {}, 'POST', 201)).id
    await req(a, base + '/notes/' + previews, {
      content: 'Plain text\n\n[Outside](https://example.test)\n\n[[Pages.pdf]]\n\n```js\n[Inside](https://example.test)\n[[Audio.wav]]\n```\n\n`[Inline](https://example.test)`',
    }, 'PATCH')
    await page.goto('/' + handle + '/notes/' + previews)
    const hoverLine = async text => {
      await page.mouse.move(1, 1)
      await editor.locator('.cm-line').filter({hasText:text}).hover({position:{x:36,y:12}})
    }
    const noPreview = async text => {
      await hoverLine(text)
      await assert.rejects(card.waitFor({state:'attached',timeout:650}), {name:'TimeoutError'})
    }
    for (const mode of ['Visual', 'Markdown']) {
      if (mode === 'Markdown') await switchEditor(mode)
      await editor.getByText('Plain text',{exact:true}).first().click()
      await page.keyboard.press('Home')
      await hoverLine('Outside')
      await card.waitFor()
      await page.keyboard.press('Shift+ArrowRight')
      await card.waitFor({state:'detached'})
      await noPreview('Pages.pdf')
      await noPreview('Outside')
      await page.keyboard.press('ArrowRight')
      await hoverLine('Pages.pdf')
      await card.locator('.cm-linkPreviewLeadingIcon[data-symbol=pdf-01]').waitFor()
      await page.mouse.move(1, 1)
      await card.waitFor({state:'detached'})
      await noPreview('Inside')
      await noPreview('Audio.wav')
      await noPreview('Inline')
    }
    await switchEditor('Visual')
    const infoNote = (await req(a, base + '/notes', {}, 'POST', 201)).id
    await req(a, base + '/notes/' + infoNote, {
      content: 'Example\n\n[Reference](https://example.test/reused)\n\nDestination',
    }, 'PATCH')
    await page.goto('/' + handle + '/notes/' + infoNote)
    await editor.getByText('Destination',{exact:true}).dblclick()
    await page.keyboard.press('ControlOrMeta+k')
    const address = page.getByLabel('Link destination',{exact:true})
    await address.fill('reused')
    await page.getByRole('option',{name:/example.test\/reused/}).waitFor()
    await address.fill('Picture')
    await page.getByRole('option',{name:/Picture.png/}).waitFor()
    await address.press('ArrowDown')
    await address.press('Enter')
    await address.waitFor({state:'hidden'})
    await page.keyboard.press('Enter')
    await page.keyboard.type('Next line')
    await editor.locator('.cm-wikilink-target').filter({hasText:'Destination'}).waitFor()
    assert.equal(await editor.locator('.cm-line').last().innerText(), 'Next line')
    await page.locator('header [data-comments-menu]').press('Enter')
    const infoButton = button('File details')
    assert.equal(await infoButton.evaluate(el => el.nextElementSibling?.getAttribute('aria-label')), 'Links')
    await infoButton.click()
    assert.ok(await infoButton.evaluate(el => el.parentElement.scrollWidth <= el.parentElement.clientWidth))
    const info = page.getByRole('group',{name:'File details'})
    await info.getByText('text/markdown').waitFor()
    await info.getByText(await page.locator('header:has-text("Share") h1').first().innerText(),{exact:true}).waitFor()
    const actors = [{ id: 'editor', name: 'An editor with a long display name', image: null }]
    await page.route('**/notes/' + infoNote + '/events', route => route.fulfill({ json: {
      events: [],
      viewers: Array.from({ length: 4 }, (_, i) => ({
        id: 'viewer-' + i, name: 'Reader ' + (i + 1), image: null,
        viewedAt: new Date(Date.now() - i * 60000).toISOString(),
      })),
    }}))
    await page.route('**/notes/' + infoNote + '/history', route => route.fulfill({ json: {
      history: Array.from({length:110},(_,i)=>({
        id:'version-'+i,noteId:infoNote,number:110-i,name:'Example',content:'Revision '+i,
        actors,attribution:null,trigger:'edit',createdAt:new Date(Date.now()-i*60000).toISOString(),current:i===0,
      })),
    }}))
    await button('Activity').click()
    const readers = page.locator('[data-slot="sidebar-group"]').filter({ hasText: 'Recent viewers' })
    await readers.getByText('Viewed by Reader 3').waitFor()
    assert.equal(await readers.getByRole('button', { name: 'Recent viewers' }).count(), 0)
    assert.equal(await readers.locator('[data-slot="avatar"]').count(), 3)
    await readers.getByRole('button', { name: 'Show more' }).click()
    await readers.getByText('Viewed by Reader 4').waitFor()
    assert.equal(await readers.locator('time').count(), 4)
    await readers.getByRole('button', { name: 'Show less' }).click()
    await readers.getByText('Viewed by Reader 4').waitFor({ state: 'detached' })
    const revisions = page.getByRole('button',{name:/Note updated by/})
    await revisions.first().waitFor()
    assert.equal(await revisions.count(), 100)
    assert.ok(await revisions.first().evaluate(row => {
      const time = row.querySelector('time')
      const avatar = row.querySelector('[data-slot="avatar"]')
      const box = row.getBoundingClientRect()
      return time.textContent && time.getBoundingClientRect().bottom <= box.bottom &&
        avatar.getBoundingClientRect().right <= box.right && row.scrollWidth <= row.clientWidth
    }))
    await page.locator('[data-slot="sidebar-group"]').filter({ has: revisions })
      .getByRole('button', { name: 'Show more' }).click()
    await revisions.nth(107).waitFor()
    assert.equal(await revisions.count(), 108)
    await revisions.nth(15).click()
    const updates = page.getByRole('dialog',{name:'Updates'})
    await updates.getByText('16',{exact:false}).first().waitFor()
    const selectedUpdate = updates.locator('button[aria-current=true]')
    await page.waitForFunction(row => {
      const parent = row.parentElement
      const box = row.getBoundingClientRect()
      const list = parent.getBoundingClientRect()
      return parent.scrollTop > 0 && box.top >= list.top - 1 && box.bottom <= list.bottom + 1
    }, await selectedUpdate.elementHandle())
    await page.keyboard.press('Escape')
    await button('Close details panel').click()
    await button('Close details panel').waitFor({ state: 'hidden' })
    // Click the visible portion of a tall image without Playwright scrolling it into view.
    const tall = (await req(a, base + '/notes', {}, 'POST', 201)).id
    await req(a, base + '/notes/' + tall, {content: 'Test\n\n![[Wide.png]]\n\nEnd'}, 'PATCH')
    await page.goto('/' + handle + '/notes/' + tall)
    await page.addStyleTag({content: '.cm-image-embed img {height:150vh;width:100%}'})
    await editor.locator('.cm-line').filter({hasText:'End'}).click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('/image')
    await page.locator('.cm-slashMenuItem').first().click()
    await picker.getByRole('tab',{name:'Workspace'}).click()
    await picker.getByRole('combobox').click()
    const scrollTop = () => page.locator('.cm-scroller').first().evaluate(el => el.scrollTop)
    const initialScroll = await scrollTop()
    const rect = await imageElement.boundingBox()
    assert.ok(rect.y < 0)
    const x = rect.x + rect.width - 60
    await page.mouse.move(x, 200)
    await page.waitForFunction(x => document.elementFromPoint(x, 200)?.matches('.cm-preview-image'), x)
    await page.mouse.click(x, 200)
    await picker.waitFor({state:'detached'})
    await page.waitForFunction(() => {
      const toolbar = document.querySelector('.cm-editorBubbleMenu')?.getBoundingClientRect()
      const header = document.querySelector('header:has(h1)').getBoundingClientRect()
      return toolbar && Math.abs(toolbar.top - header.bottom - 8) <= 1
    })
    assert.equal(await embed.getAttribute('aria-pressed'), 'true')
    assert.equal(await scrollTop(), initialScroll)
    const boldNote = (await req(a, base + '/notes', {}, 'POST', 201)).id
    await req(a, base + '/notes/' + boldNote, {content:'Before **word** after\n**word**\n**first second**'},'PATCH')
    await page.goto('/' + handle + '/notes/' + boldNote)
    const boldLines = editor.locator('.cm-line')
    for (const [i, start, length] of [[0, 7, 4], [1, 0, 4], [2, 0, 5]]) {
      const line = boldLines.nth(i)
      await line.click()
      await page.keyboard.press('Home')
      for (let j = 0; j < start; j++) await page.keyboard.press('ArrowRight')
      for (let j = 0; j < length; j++) await page.keyboard.press('Shift+ArrowRight')
      await button('Bold').waitFor()
      assert.equal(await button('Bold').getAttribute('aria-pressed'), 'true')
      if (i === 0) {
        const bold = button('Bold')
        await bold.hover()
        for (const colorScheme of ['light', 'dark']) {
          await page.emulateMedia({ colorScheme })
          await page.waitForFunction(dark => document.documentElement.classList.contains('dark') === dark,
            colorScheme === 'dark')
          const accent = await bold.evaluate(el => {
            const probe = document.createElement('span')
            probe.style.color = 'var(--accent)'
            el.append(probe)
            const color = getComputedStyle(probe).color
            probe.remove()
            return color
          })
          await page.waitForFunction(({ el, accent }) => getComputedStyle(el).backgroundColor === accent,
            { el: await bold.elementHandle(), accent })
          assert.equal(await bold.evaluate(el => getComputedStyle(el).backgroundImage), 'none')
          assert.deepEqual(await bold.evaluate(actionStyle), ['28px', accent, '0px', '0px', 'none'])
        }
        assert.equal(await button('Clear inline formatting').getAttribute('aria-pressed'), null)
      }
      if (i === 1) await page.keyboard.press('ControlOrMeta+b')
      else await button('Bold').click()
      assert.equal(await line.innerText(), ['Before word after', 'word', 'first second'][i])
      assert.deepEqual(await line.locator('.tok-strong').allTextContents(), i === 2 ? ['second'] : [])
      if (i === 2) {
        await page.keyboard.press('ArrowRight')
        await page.keyboard.insertText('!')
        assert.equal(await line.innerText(), 'first! second')
        await page.keyboard.press('ControlOrMeta+z')
        await page.keyboard.press('ControlOrMeta+z')
        assert.equal(await line.locator('.tok-strong').innerText(), 'first second')
      }
    }

    const inlineNote = (await req(a, base + '/notes', {}, 'POST', 201)).id
    await req(a, base + '/notes/' + inlineNote, { content: 'one word here\n*first second*\n***both***' }, 'PATCH')
    await page.goto('/' + handle + '/notes/' + inlineNote)
    const selectWord = async (i, start, length) => {
      const line = editor.locator('.cm-line').nth(i)
      await line.click()
      await page.keyboard.press('Home')
      for (let j = 0; j < start; j++) await page.keyboard.press('ArrowRight')
      for (let j = 0; j < length; j++) await page.keyboard.press('Shift+ArrowRight')
      await button('Italic').waitFor()
      return line
    }
    const wordLine = await selectWord(0, 4, 4)
    await page.keyboard.press('ControlOrMeta+i')
    await button('Italic').waitFor()
    assert.equal(await button('Italic').getAttribute('aria-pressed'), 'true')
    await page.keyboard.press('ControlOrMeta+i')
    assert.equal(await wordLine.locator('.tok-strong,.tok-emphasis').count(), 0)
    assert.equal(await wordLine.innerText(), 'one word here')
    const partialLine = await selectWord(1, 0, 5)
    assert.equal(await button('Italic').getAttribute('aria-pressed'), 'true')
    await button('Italic').click()
    assert.deepEqual(await partialLine.locator('.tok-emphasis').allTextContents(), ['second'])
    const bothLine = await selectWord(2, 0, 4)
    await button('Code').click()
    await selectWord(2, 0, 4)
    for (const label of ['Bold', 'Italic', 'Code']) {
      assert.equal(await button(label).getAttribute('aria-pressed'), 'true', label)
    }
    await button('Clear inline formatting').click()
    assert.equal(await bothLine.innerText(), 'both')
    await selectWord(2, 0, 4)
    for (const label of ['Bold', 'Italic', 'Code']) {
      assert.equal(await button(label).getAttribute('aria-pressed'), 'false', label)
    }

    const navNote = (await req(a, base + '/notes', {}, 'POST', 201)).id
    await req(a, base + '/notes/' + navNote, {
      content: 'Before\n![[Picture.png]]\n[![Logo](Picture.png)](https://example.test)\nAfter',
    }, 'PATCH')
    await page.goto('/' + handle + '/notes/' + navNote)
    const pics = editor.locator('.cm-image-embed')
    await pics.last().waitFor()
    await editor.locator('.cm-line').first().click()
    await page.keyboard.press('End')
    const original = await pics.first().locator('img').elementHandle()
    const selectedPic = async index => {
      await editor.locator('.cm-image-embed[aria-pressed=true]').waitFor()
      assert.equal(await pics.nth(index).getAttribute('aria-pressed'), 'true')
      assert.equal(await page.locator('.cm-cursorLayer').first().evaluate(el => getComputedStyle(el).visibility), 'hidden')
      assert.ok(await editor.evaluate(el => el === document.activeElement))
    }
    await page.keyboard.press('ArrowDown')
    await selectedPic(0)
    await page.keyboard.press('ArrowDown')
    await selectedPic(1)
    for (const label of ['New label', 'New label']) {
      await button('Edit alt text').click()
      const input = page.getByRole('textbox', { name: 'Alt text' })
      await input.fill(label)
      await input.press('Enter')
      await input.waitFor({ state: 'hidden' })
      await selectedPic(1)
      assert.equal(await pics.last().locator('img').getAttribute('alt'), label)
    }
    await page.keyboard.press('ArrowDown')
    assert.ok(await editor.locator('.cm-line').last().evaluate(el => el.contains(getSelection().focusNode)))
    await page.keyboard.press('ArrowUp')
    await selectedPic(1)
    await page.keyboard.press('ArrowUp')
    await selectedPic(0)
    await page.keyboard.press('ArrowUp')
    assert.ok(await editor.locator('.cm-line').first().evaluate(el => el.contains(getSelection().focusNode)))
    assert.ok(await original.evaluate(el => el.isConnected), 'Navigation remounted the image')

    const dropNote = (await req(a, base + '/notes', {}, 'POST', 201)).id
    const dropBody = 'Start\n[![[Picture.png]]](https://example.test/picture)\n![[Clip.webm]]\n![[Data.csv]]\nEnd'
    await req(a, base + '/notes/' + dropNote, { content: dropBody }, 'PATCH')
    await page.goto('/' + handle + '/notes/' + dropNote)
    await editor.locator('.cm-image-embed').waitFor()
    const guide = page.locator('.cm-file-drop-line')
    const firstLine = editor.locator('.cm-line').first()
    const moveAbove = async source => {
      await source.scrollIntoViewIfNeeded()
      const start = await source.boundingBox()
      const end = await firstLine.boundingBox()
      await page.mouse.move(start.x + start.width * 0.5, start.y + start.height * 0.62)
      await page.mouse.down()
      await page.mouse.move(end.x + 55, end.y + 5, {steps:12})
      await page.mouse.move(end.x + 60, end.y + 4)
      await guide.waitFor()
      const bar = await guide.boundingBox()
      assert.ok(Math.abs(bar.y + bar.height/2 - end.y) < 2)
      assert.ok(Math.abs(bar.width - end.width) < 2)
      await page.mouse.up()
      await guide.waitFor({state:'detached'})
    }
    for (const selector of ['.cm-preview-image', 'video', '.cm-file-card']) {
      await moveAbove(editor.locator(selector).first())
      await firstLine.locator(selector).waitFor()
      if (selector === '.cm-preview-image') {
        await firstLine.locator(selector).click()
        await button('Link').click()
        assert.equal(await field.inputValue(), 'https://example.test/picture')
        await field.press('Escape')
      }
      await editor.focus()
      await page.keyboard.press('ControlOrMeta+z')
      await firstLine.getByText('Start',{exact:true}).waitFor()
    }
    const sidebarFile = page.locator('[data-sidebar-file-id][title="Picture.png"]').first()
    assert.equal(await sidebarFile.locator('[data-symbol=image-01]').count(), 1)
    await moveAbove(sidebarFile)
    await firstLine.locator('.cm-preview-image').waitFor()
    assert.equal(await editor.locator('.cm-preview-image').count(), 2)
    await editor.focus()
    await page.keyboard.press('ControlOrMeta+z')
    await firstLine.getByText('Start',{exact:true}).waitFor()
    const lastLine = editor.locator('.cm-line').last()
    await lastLine.evaluate((el, bytes) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([new Uint8Array(bytes)],'Dropped.png',{type:'image/png'}))
      const rect = el.getBoundingClientRect()
      const fire = type => el.dispatchEvent(new DragEvent(type, {
        bubbles:true, cancelable:true, dataTransfer, clientX:rect.left+20, clientY:rect.bottom-3,
      }))
      fire('dragover')
      const indicator = document.querySelector('.cm-file-drop-line')
      if (!indicator || Math.abs(indicator.getBoundingClientRect().top + 1 - rect.bottom) > 2) throw Error('Missing upload indicator')
      fire('drop')
    }, Array.from(readFileSync('public/assets/email-logo.png')))
    await lastLine.locator('.cm-preview-image').waitFor()
    await guide.waitFor({state:'detached'})
    console.log('File routes, PDF pages, inline embeds, download, image fitting and document fallback passed')
  } finally {
    await browser.close()
  }
}
