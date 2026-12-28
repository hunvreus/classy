import { readFile } from 'node:fs/promises'
import tailwindcss from '@tailwindcss/vite'
import { build as buildStyles } from 'vite'
import { build } from 'esbuild'
import { firefox } from 'playwright-core'
import assert from 'node:assert/strict'

async function loadStyles() {
  if (process.env.CLASSY_EDITOR_CSS) return readFile(process.env.CLASSY_EDITOR_CSS, 'utf8')
  const result = await buildStyles({
    configFile: false,
    logLevel: 'error',
    plugins: [tailwindcss()],
    build: { write: false, rolldownOptions: { input: 'apps/web/src/styles.css' } },
  })
  const css = [result].flat().flatMap(build => build.output).find(file => file.fileName.endsWith('.css'))
  assert.ok(css, 'Vite did not emit the app stylesheet')
  return css.source
}

async function checkFirstPaint(browser) {
  // Hold the application module back so a later React paint cannot mask a flash.
  const html = await readFile('index.html', 'utf8')
  for (const [path, system, theme, color] of [
    ['/login', 'dark', 'system', 'rgb(27, 28, 30)'],
    ['/login', 'light', 'dark', 'rgb(27, 28, 30)'],
    ['/login', 'dark', 'light', 'rgb(244, 244, 245)'],
    ['/settings/account', 'dark', 'system', 'rgb(24, 25, 27)'],
  ]) {
    const page = await browser.newPage({ colorScheme: system })
    try {
      await page.addInitScript(value => localStorage.setItem('classy:theme', value), theme)
      await page.route('**/*', route => route.request().isNavigationRequest()
        ? route.fulfill({ contentType: 'text/html', body: html })
        : route.abort())
      await page.goto('https://classy.test' + path)
      const background = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)
      assert.equal(background, color, path + ' ' + system + '/' + theme)
      const root = page.locator('#root')
      const startup = page.getByRole('status')
      assert.equal(await startup.textContent(), 'Loading Classy…')
      assert.deepEqual(await startup.evaluate(el => {
        const style = getComputedStyle(el)
        return [style.position, style.whiteSpace, getComputedStyle(el, '::before').width]
      }), ['fixed', 'nowrap', '16px'])
      await root.evaluate(el => el.append(document.createElement('main')))
      assert.equal(await page.locator('.startup').evaluate(el => getComputedStyle(el).display), 'none')
    } finally {
      await page.close()
    }
  }
}

async function checkStyles(browser, styles) {
  const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 640, height: 280 } })
  try {
    await page.setContent(`<!doctype html>
      <div class="editor-root"><div class="cm-fenced-code-line"><span></span></div></div>
      <div class="cm-linkPreviewTooltip" data-state="open">
        <a href="#note" class="cm-linkPreviewCard"><span class="cm-previewLoadingLine">Preview</span></a>
      </div>`)
    await page.addStyleTag({ content: styles })
    await page.keyboard.press('Tab')
    const preview = page.locator('.cm-linkPreviewCard')
    assert.ok(await preview.evaluate(el => {
      const style = getComputedStyle(el)
      return el.matches(':focus-visible') && style.outlineWidth === '2px' && style.outlineOffset === '2px'
    }))
    assert.equal(await preview.evaluate(el => getComputedStyle(el).transitionDuration), '0s')
    for (const el of [preview, page.locator('.cm-previewLoadingLine')]) {
      assert.equal(await el.evaluate(node => getComputedStyle(node).animationName), 'none')
    }

    // Composite the actual token and translucent code surface over both selection states.
    for (const theme of ['light', 'dark']) {
      const ratios = await page.evaluate(theme => {
        document.documentElement.className = theme
        const ctx = document.createElement('canvas').getContext('2d')
        function luminance(...layers) {
          ctx.clearRect(0, 0, 1, 1)
          for (const color of layers) {
            if (!CSS.supports('color', color)) throw new Error('Invalid layer ' + color)
            ctx.fillStyle = '#ff00ff'
            ctx.fillStyle = color
            if (ctx.fillStyle === '#ff00ff') throw new Error('Unsupported canvas color ' + color)
            ctx.fillRect(0, 0, 1, 1)
          }
          const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, n => n / 255)
            .map(n => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)
          return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        const token = document.querySelector('.cm-fenced-code-line span')
        const code = getComputedStyle(token.parentElement).backgroundColor
        const values = {}
        for (const background of ['--background', '--editor-selection']) {
          const layers = [getComputedStyle(document.body).getPropertyValue(background), code]
          const surface = luminance(...layers)
          for (const name of ['meta', 'comment', 'keyword', 'property', 'string']) {
            token.className = 'tok-' + name
            const text = luminance(...layers, getComputedStyle(token).color)
            values[background + '/' + name] = (Math.max(surface, text) + .05) / (Math.min(surface, text) + .05)
          }
        }
        return values
      }, theme)
      for (const [name, ratio] of Object.entries(ratios)) {
        assert.ok(ratio >= 4.5, `${theme} ${name} contrast ${ratio}`)
      }
    }
    for (const slot of ['dialog-content', 'alert-dialog-content']) {
      const box = await page.evaluate(slot => {
        const el = document.createElement('div')
        el.dataset.slot = slot
        el.innerHTML = '<div style="height: 500px"></div>'
        document.body.append(el)
        el.scrollTop = 500
        return { fits: el.offsetHeight <= innerHeight, scrolls: el.scrollTop > 0 }
      }, slot)
      assert.deepEqual(box, { fits: true, scrolls: true })
    }
  } finally {
    await page.close()
  }
}

async function checkEditor() {
  const { outputFiles } = await build({
    entryPoints: ['scripts/test/drive-editor.ts'], bundle: true, write: false, platform: 'browser',
    tsconfig: 'tsconfig.json', external: ['pdfjs-dist', 'pdfjs-dist/*'],
  })
  const browser = await firefox.launch()
  const errors = []
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(5000)
    page.on('pageerror', error => errors.push(error.message))
    await page.route('http://classy.test/**', route => route.fulfill(
      route.request().url().endsWith('/content')
        ? { contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"/>' }
        : { contentType: 'text/html', body: '<!doctype html><body></body>' },
    ))
    await page.goto('http://classy.test/')
    const styles = await loadStyles()
    await checkFirstPaint(browser)
    await checkStyles(browser, styles)
    await page.addStyleTag({ content: styles })
    await page.addScriptTag({ content: outputFiles[0].text })
    // Keep the final quote mounted alongside the heading in CodeMirror's viewport.
    const viewportSize = page.viewportSize()
    await page.setViewportSize({ width: viewportSize.width, height: 2200 })
    const original = await page.evaluate(() => {
      window.preview = window.previewFixture()
      return window.preview.read()
    })
    const heading = page.locator('section .cm-line').filter({ hasText: /^(# )?Project$/ })
    assert.equal(await heading.innerText(), 'Project')
    const subheading = page.locator('section .cm-line').filter({ hasText: 'Milestones' })
    const size = line => line.evaluate(el => parseFloat(getComputedStyle(el).fontSize))
    const body = page.locator('section .cm-line').filter({ hasText: 'First item' })
    const textSizes = () => body.evaluate(line => {
      const root = line.closest('.editor-root')
      const original = root.className
      const sizes = ['sm', 'base', 'lg'].map(size => {
        root.className = original + ' editor-size-' + size
        const style = getComputedStyle(line)
        return [parseFloat(style.fontSize), parseFloat(style.lineHeight)]
      })
      root.className = original
      return sizes
    })
    assert.deepEqual(await textSizes(), [[14, 24.5], [16, 28], [18, 31.5]])
    assert.ok(await size(heading) > await size(subheading) && await size(subheading) > await size(body))
    assert.deepEqual(await page.locator('section .cm-preview-marker').allTextContents(), ['•', '•', '1.'])
    assert.equal(await page.locator('section .cm-preview-quote').innerText(), 'Quoted text')
    await page.evaluate(() => window.preview.switchAndUndo())
    assert.deepEqual(await textSizes(), [[13, 24], [15, 28], [17, 32]])
    assert.equal(await size(heading), await size(body))
    assert.equal(await body.innerText(), '- First item')
    assert.equal(await page.locator('section .cm-preview-quote').count(), 0)
    assert.equal(await heading.innerText(), '# Project')
    assert.equal(await page.evaluate(() => window.preview.read()), original)
    await page.evaluate(() => window.preview.showPreview())
    assert.equal(await heading.innerText(), 'Project')
    assert.equal(await page.locator('section .md-table-row').count(), 2)
    assert.equal(await page.locator('section img.cm-preview-image').count(), 2)
    assert.equal(await page.getByRole('img', { name: 'Wiki logo' }).count(), 1)
    assert.equal(await page.locator('section audio[controls]').count(), 1)
    assert.equal((await page.locator('section').innerText()).split('![[Logo.png]]').length, 3)
    assert.equal(await page.locator('section .cm-image-embed[aria-label*="Missing.png"] .cm-image-fallback').textContent(), '"Missing.png" not found')
    assert.equal(await page.locator('section .cm-image-embed[aria-label*="Remote"] .cm-image-fallback').textContent(), '"https://example.invalid/blocked.png" not found')
    assert.equal(await page.getByRole('img', { name: 'Project logo' }).count(), 1)
    assert.equal(await page.locator('section img.cm-preview-image').first().evaluate(async image => {
      await image.decode()
      return image.height
    }), 300)
    assert.match(await page.locator('section').innerText(), /const answer = 42/)
    assert.equal(await page.locator('section .cm-preview-link').filter({ hasText: 'Example' }).innerText(), 'Example')
    assert.doesNotMatch(await page.locator('section').innerText(), /example.invalid\/page/)
    const layout = await page.locator('section .md-table-row').evaluateAll(([header, row]) => ({
      gap: row.getBoundingClientRect().top - header.getBoundingClientRect().bottom,
      widths: [header, row].map(el => Array.from(el.querySelectorAll(".md-table-cell"), cell => cell.getBoundingClientRect().width)),
    }))
    assert.ok(Math.abs(layout.gap) <= 1, JSON.stringify(layout))
    assert.deepEqual(...layout.widths)
    const cells = page.locator('section .md-table-row:not(.md-table-header) .md-table-cell')
    assert.deepEqual(await cells.evaluateAll(nodes => nodes.map(n => n.textContent.trim())), ['Test | pipe', '', 'Pass'])
    assert.deepEqual(await cells.evaluateAll(nodes => nodes.map(n => n.style.textAlign)), ['left', 'center', 'right'])
    for (const target of ['Pass', 'Logo.png', '[ ]']) {
      await page.evaluate(value => window.preview.cursor(value), target)
      assert.equal(await page.locator('section .cm-ySelectionCaret').count(), 1, target)
      assert.equal(await page.evaluate(() => window.preview.read()), original)
      await page.evaluate(() => window.preview.cursor(null))
      assert.equal(await page.locator('section .cm-ySelectionCaret').count(), 0)
      assert.equal(await page.locator('section .md-table-row').count(), 2)
    }
    const task = page.getByRole('checkbox', { name: 'Ship', exact: true })
    assert.equal(await page.getByRole('checkbox', { name: 'Review' }).isChecked(), true)
    const checkTask = async expected => {
      assert.deepEqual(await page.evaluate(() => [window.preview.read(), window.preview.shared()]), [expected, expected])
    }
    await task.focus()
    await page.keyboard.press('Space')
    assert.equal(await task.isChecked(), true)
    assert.equal(await task.evaluate(input => document.activeElement === input), true, 'Keep focus on task after Space')
    await checkTask(original.replace('[ ]', '[x]'))
    await page.keyboard.press('Space')
    await checkTask(original)
    await page.keyboard.press('Tab')
    assert.equal(await page.getByRole('checkbox', { name: 'Review' }).evaluate(input => document.activeElement === input), true)
    await task.click()
    await checkTask(original.replace('[ ]', '[x]'))
    const logo = page.getByRole('img', { name: 'Project logo' })
    await logo.click()
    await page.keyboard.press('ArrowRight')
    assert.equal(await page.evaluate(() => window.preview.head()), original.indexOf('[Example]'))
    await page.keyboard.press('ArrowLeft')
    assert.equal(await logo.evaluate(el => el.closest('.cm-image-embed').getAttribute('aria-pressed')), 'true')
    await page.keyboard.press('ArrowLeft')
    assert.equal(await page.evaluate(() => window.preview.head()), original.indexOf('[![Project logo]') - 1)
    await page.evaluate(() => window.preview.close())
    await page.setViewportSize(viewportSize)
    const press = key => page.keyboard.press(key)
    const startBlock = async (value, tools) => page.evaluate(([text, kind]) => {
      window.block = window.documentFixture(text, kind)
      window.block.focus()
    }, [value, tools])
    const checkBlock = async expected => {
      assert.deepEqual(await page.evaluate(() => window.block.read()), [expected, expected])
    }
    const closeBlock = () => page.evaluate(() => window.block.close())
    const longPath = 'https://example.invalid/' + 'folder/'.repeat(30) + 'missing.png'
    const missing = '![Photo](' + longPath + ')'
    await startBlock(missing, 'bubble')
    const placeholder = page.locator('.cm-image-fallback')
    for (const size of [{width: 375, height: 650}, viewportSize]) {
      await page.setViewportSize(size)
      assert.ok(await placeholder.evaluate(el => {
        const style = getComputedStyle(el)
        const path = el.querySelector('bdi')
        return path.scrollWidth > path.clientWidth && path.title === path.textContent && el.scrollWidth <= el.clientWidth &&
          el.offsetHeight <= 100 && el.offsetWidth === el.closest('.cm-line').clientWidth &&
          style.flexDirection === 'row' &&
          style.borderTopWidth === '0px' && style.alignItems === 'center' && style.justifyContent === 'center' &&
          style.backgroundColor !== 'rgba(0, 0, 0, 0)'
      }))
    }
    await placeholder.click()
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    assert.equal(await page.evaluate(() => window.block.commentSelection()), missing)
    await placeholder.click()
    await page.getByRole('button', { name: 'Edit alt text' }).click()
    const altInput = page.getByLabel('Alt text', {exact:true})
    assert.equal(await altInput.inputValue(), 'Photo')
    await altInput.fill('Landscape')
    await altInput.press('Enter')
    await checkBlock(missing.replace('Photo', 'Landscape'))
    await closeBlock()
    await startBlock('Intro\n\n' + missing, 'bubble')
    await placeholder.click()
    await page.getByRole('button', { name: 'Edit alt text' }).click()
    await altInput.fill('Landscape')
    await page.evaluate(() => window.block.replaceFromPeer(0, 0, 'New '))
    await checkBlock('New Intro\n\n' + missing)
    assert.equal(await altInput.inputValue({ timeout: 1500 }), 'Landscape')
    await altInput.press('Enter')
    await checkBlock('New Intro\n\n' + missing.replace('Photo', 'Landscape'))
    await closeBlock()

    const imageRun = 'Before\n' + missing + '\n![[missing.png]]\nAfter'
    await startBlock(imageRun)
    const selectedPhoto = page.locator('.cm-image-embed[aria-pressed=true]')
    await placeholder.first().click()
    await press('ArrowLeft')
    assert.equal(await page.evaluate(() => window.block.head()), 'Before'.length)
    await press('ArrowRight')
    assert.match(await selectedPhoto.getAttribute('aria-label'), /Photo/)
    await press('ArrowRight')
    assert.match(await selectedPhoto.getAttribute('aria-label'), /missing.png/)
    await press('ArrowRight')
    assert.equal(await page.evaluate(() => window.block.head()), imageRun.indexOf('After'))
    await press('ArrowLeft')
    assert.match(await selectedPhoto.getAttribute('aria-label'), /missing.png/)
    await checkBlock(imageRun)
    await closeBlock()
    await startBlock('---\ntitle: Test\n---\n' + missing)
    await placeholder.click()
    for (const key of ['ArrowLeft', 'ArrowRight']) {
      await press(key)
      assert.equal(await selectedPhoto.count(), 1)
    }
    await closeBlock()
    const outsideRequests = []
    const recordPreview = request => {
      if (request.url().includes('/api/preview?')) outsideRequests.push(request.url())
    }
    page.on('request', recordPreview)
    await startBlock('[Report](<./A (1).pdf> "Read report")\n\n[Summary](../Summary.md)\n\n[Missing](gone.pdf)\n\n[Reference][pdf]\n\n[pdf]: ./A%20(1).pdf', 'links')
    for (const [label, expected] of [['Report', 'A (1).pdf'], ['Summary', 'Summary'], ['Missing', 'File not found'], ['Reference', 'A (1).pdf']]) {
      await page.mouse.move(600, 260, { steps: 4 })
      const card = page.locator('.cm-linkPreviewTooltip[data-state=open] .cm-linkPreviewCard')
      await card.waitFor({ state: 'hidden' })
      await page.locator('.cm-preview-link').filter({ hasText: label }).hover()
      await card.filter({ hasText: expected }).waitFor()
      if (label === 'Missing') assert.equal(await card.getAttribute('href'), null)
      else {
        assert.equal(await card.getAttribute('href'), label === 'Summary' ? '/space/notes/c' : '/api/workspaces/a/files/b/content')
        await card.locator('[data-symbol=arrow-right-02]').waitFor()
      }
    }
    page.off('request', recordPreview)
    assert.deepEqual(outsideRequests, [])
    await closeBlock()
    await startBlock('[file](file.txt)')
    await press('ArrowLeft')
    await press(await page.evaluate(() => /Mac/.test(navigator.platform)) ? 'Meta+Shift+ArrowRight' : 'Shift+End')
    await press('Backspace')
    await checkBlock('[fil](file.txt)')
    await page.evaluate(() => window.block.undo())
    await checkBlock('[file](file.txt)')
    await press('ControlOrMeta+f')
    await page.locator('.cm-search input[name=search]').fill('file')
    await press('Escape')
    await page.locator('.cm-search').waitFor({ state: 'detached' })
    await closeBlock()
    const onlyHeader = '---\na: {b: 1}\n---'
    await startBlock(onlyHeader)
    await press('ControlOrMeta+a')
    await press('Backspace')
    await checkBlock(onlyHeader)
    await page.keyboard.type('Hi')
    await checkBlock(onlyHeader + '\nHi')
    await page.evaluate(() => window.block.undo())
    await checkBlock(onlyHeader)
    await closeBlock()

    await startBlock('---\ncover: first.png\n---\nBody')
    const fallback = page.locator('[data-state=open] > [data-preview-state=fallback]')
    const extraControls = page.locator('.cm-property-value svg, .cm-property-value button, .cm-property-value [tabindex="0"]')
    const cover = page.getByLabel('cover', { exact: true })
    await cover.fill('next.png')
    await cover.click()
    await page.getByText('No images in this workspace').waitFor()
    await press('Escape')
    assert.equal(await cover.inputValue(), 'first.png')
    await checkBlock('---\ncover: first.png\n---\nBody')
    await cover.fill('next.png')
    await press('Enter')
    await page.mouse.move(1, 1)
    await cover.hover()
    await fallback.filter({hasText: 'Image not found'}).waitFor()
    assert.equal(await extraControls.count(), 0)
    await fallback.locator('[data-symbol="image-off"]').waitFor()
    await checkBlock('---\ncover: next.png\n---\nBody')
    await closeBlock()

    await startBlock('---\ncover: missing.png\n---\nBody', 'files')
    await page.mouse.move(1, 1)
    await cover.hover()
    await fallback.filter({hasText: 'Image not found'}).waitFor()
    assert.equal(await extraControls.count(), 0)
    await page.getByLabel('Property name', {exact: true}).focus()
    await press('Tab')
    const fileDialog = page.getByRole('dialog', {name: 'Insert image'})
    await fileDialog.waitFor()
    assert.equal(await fileDialog.locator('input:not([hidden])').count(), 0)
    assert.equal(await cover.evaluate(el => document.activeElement === el), true)
    await cover.fill('nothing')
    await page.getByText('No matching images').waitFor()
    await cover.fill('Logo')
    await page.getByRole('option', { name: /Logo.png/ }).waitFor()
    await press('ArrowDown')
    await press('Enter')
    await page.waitForFunction(() => document.querySelector('.cm-property-value textarea')?.value === 'assets/Logo.png')
    assert.equal(await page.locator('.cm-property-value button').count(), 0)
    // Keyboard selection replaces the field beneath the stationary pointer.
    await page.mouse.move(1, 1)
    await cover.hover()
    await page.locator('.cm-mediaPreviewCard[data-preview-state=loaded] img[alt="Logo.png"]').waitFor()
    await checkBlock('---\ncover: assets/Logo.png\n---\nBody')
    await closeBlock()

    await startBlock('---\nbrief: missing.pdf\n---\nBody', 'files')
    await page.mouse.move(1, 1)
    await page.getByLabel('brief', {exact: true}).hover()
    await fallback.filter({hasText: 'File not found'}).waitFor()
    await fallback.locator('[data-symbol="file-not-found"]').waitFor()
    assert.equal(await extraControls.count(), 0)
    await closeBlock()

    for (const [code, message] of [[404, 'Link not found'], [503, 'Preview unavailable'], [200, 'Preview unavailable']]) {
      const url = 'https://example.org/preview-' + code
      let loadingHeight
      await page.route('**/api/preview?**', async route => {
        loadingHeight = await page.locator('.cm-previewLoadingContent').evaluate(el => el.offsetHeight)
        await route.fulfill({ status: code, json: {
          url, title: null, description: null, favicon: 'https://example.org/favicon.ico',
        } })
      }, { times: 1 })
      await startBlock('---\nsite: ' + url + '\n---\nBody')
      await page.mouse.move(1, 1)
      await page.getByLabel('site', { exact: true }).hover()
      const messageRow = fallback.locator('.cm-previewFallbackContent').filter({hasText: message})
      await messageRow.locator('[data-symbol="link-off"]').waitFor()
      assert.equal(await messageRow.evaluate(el => el.offsetHeight), loadingHeight, 'The preview should stay in place when metadata is unavailable')
      assert.equal(await messageRow.evaluate(el => getComputedStyle(el).justifyContent), 'center')
      assert.equal(await fallback.getAttribute('href'), url, 'An unavailable preview does not disable an otherwise valid URL')
      await closeBlock()
    }
    await startBlock('---\nsite: https://example.org\n---\nBody')
    let previewRequests = 0
    await page.route('**/api/preview?**', route => {
      previewRequests++
      return route.fulfill({json: {url: 'https://example.org', title: 'Example site', description: 'Link preview', favicon: null}})
    })
    const site = page.getByLabel('site', {exact: true})
    assert.equal(await page.locator('.cm-property-value button').count(), 0)
    for (const size of [{width: 390, height: 844}, viewportSize]) {
      await page.setViewportSize(size)
      const [field, theme] = await site.evaluate(el => window.fieldTypography(el))
      assert.deepEqual(field, theme)
    }
    assert.equal(previewRequests, 0)
    await page.getByLabel('Property name', {exact: true}).focus()
    await press('Tab')
    const linkCard = page.locator('.cm-linkPreviewCard')
    await linkCard.getByText('Example site').waitFor()
    assert.equal(await linkCard.getAttribute('href'), 'https://example.org')
    assert.equal(previewRequests, 1)
    await site.fill('fd')
    await fallback.filter({hasText: 'Enter an http:// or https:// URL.'}).waitFor()
    assert.equal(await fallback.getAttribute('href'), null)
    assert.equal(await extraControls.count(), 0)
    assert.equal(previewRequests, 1)
    assert.equal(await page.getByLabel('Open https://example.org').count(), 0)
    await page.locator('.cm-line').last().click()
    assert.equal(await site.inputValue(), 'https://example.org')
    assert.equal(await site.evaluate(el => getComputedStyle(el).borderColor), 'rgba(0, 0, 0, 0)')
    await checkBlock('---\nsite: https://example.org\n---\nBody')
    await closeBlock()

    const visual = '---\ntitle: Review\n---\n\nText[^a] &amp; $x^2$\n\n---\n\n> [!TIP]\n> Check this\n\n[^a]: A note.'
    await startBlock(visual)
    await page.locator('.cm-rendered-InlineMath math').waitFor()
    const rule = page.locator('.cm-divider')
    assert.ok(await rule.evaluate(el => el.offsetWidth >= el.parentElement.clientWidth * 0.9 && el.offsetHeight >= 1))
    assert.equal(await page.locator('.cm-callout-title').innerText(), 'Tip')
    assert.equal(await page.locator('.cm-property-title').innerText(), 'Properties (1)')
    assert.ok(await page.locator('.cm-properties').evaluate(host => {
      const left = host.querySelector('.cm-property-row').getBoundingClientRect().left
      const title = host.querySelector('.cm-property-title')
      const add = host.querySelector('.cm-property-add')
      if (getComputedStyle(title).backgroundColor !== getComputedStyle(add).backgroundColor) return false
      const type = host.querySelector('.cm-property-type')
      if (type.dataset.variant !== 'ghost' || type.dataset.size !== 'icon-sm') return false
      return ['.cm-property-title', '.cm-property-add'].every(selector => {
        const button = host.querySelector(selector)
        return button.getBoundingClientRect().left === left && button.dataset.variant === 'ghost' && button.dataset.size === 'sm'
      })
    }))
    await rule.click()
    assert.equal(await rule.evaluate(el => getComputedStyle(el).outlineStyle), 'solid')
    await press('ArrowDown')
    await page.locator('.cm-callout-trigger').click()
    const menuIcon = page.getByRole('menuitem', { name: 'Warning' }).locator('svg').first()
    assert.ok(await menuIcon.evaluate(icon => getComputedStyle(icon).color === getComputedStyle(icon.parentElement).color))
    await page.getByRole('menuitem', { name: 'Warning' }).click()
    await checkBlock(visual.replace('[!TIP]', '[!WARNING]'))
    await page.evaluate(() => window.block.undo())
    await checkBlock(visual)
    await page.locator('.cm-footnote').click()
    await page.getByRole('button', { name: 'Go to footnote' }).click()
    assert.equal(await page.evaluate(() => window.block.head()), visual.lastIndexOf('[^a]'))
    await page.locator('.cm-footnote-number').click()
    assert.equal(await page.evaluate(() => window.block.head()), visual.indexOf('[^a]'))
    await checkBlock(visual)
    await page.locator('.cm-property-value textarea').fill('Edited')
    await page.keyboard.press('Enter')
    await checkBlock(visual.replace('Review', 'Edited'))
    await page.evaluate(() => window.block.undo())
    await checkBlock(visual)
    await page.evaluate(() => window.block.sourceMode())
    assert.equal(await rule.count(), 0)
    await checkBlock(visual)
    await closeBlock()
    await startBlock('---\ntitle: Alice\n---\nBody')
    await page.getByLabel('Property name', { exact: true }).fill('author')
    await page.keyboard.press('Enter')
    await checkBlock('---\nauthor: Alice\n---\nBody')
    assert.ok(await page.getByLabel('author', { exact: true }).evaluate(field => field === document.activeElement))
    await page.getByLabel('author', { exact: true }).fill('Bob')
    await page.evaluate(() => window.block.replaceFromPeer(4, 10, 'writer'))
    const renamed = page.getByLabel('writer', { exact: true })
    assert.ok(await renamed.evaluate(field => field === document.activeElement))
    assert.equal(await renamed.inputValue(), 'Bob')
    await press('Enter')
    await page.getByRole('button', { name: 'Keep mine' }).click()
    await checkBlock('---\nwriter: Bob\n---\nBody')
    await closeBlock()
    await startBlock('Body', 'bubble')
    // Send the physical key. A literal lowercase letter forces Firefox to report
    // an unshifted key, so CodeMirror runs Find or Undo before the shifted binding.
    await page.keyboard.press('ControlOrMeta+Shift+KeyF')
    const noteInput = page.getByRole('textbox', { name: 'Footnote text' })
    await noteInput.fill('Explanation')
    await page.keyboard.press('Enter')
    await checkBlock('Body[^1]\n\n[^1]: Explanation')
    await page.keyboard.press('Backspace')
    await checkBlock('Body')
    await page.evaluate(() => window.block.undo())
    await checkBlock('Body[^1]\n\n[^1]: Explanation')
    await closeBlock()
    await startBlock('Body')
    await page.evaluate(() => window.block.addProperty())
    await page.locator('.cm-property-row').waitFor()
    assert.equal(await page.locator('.cm-property-row').count(), 1)
    await checkBlock('Body')
    await page.getByLabel('New property name').fill('status')
    await page.keyboard.press('Enter')
    await checkBlock('Body')
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'New property value')
    await page.locator('.cm-property-value textarea').fill('Draft')
    await page.keyboard.press('Enter')
    await checkBlock('---\nstatus: Draft\n---\nBody')
    await page.getByRole('button', { name: 'Add property', exact: true }).click()
    const draftKey = page.getByLabel('New property name')
    await draftKey.fill('status')
    await press('Tab')
    await page.getByRole('tooltip', {name: 'Name already used.'}).waitFor()
    assert.equal(await draftKey.getAttribute('aria-invalid'), 'true')
    const checkErrorFocus = async field => {
      await page.waitForFunction(() => {
        const style = getComputedStyle(document.activeElement)
        const expected = document.createElement('span')
        expected.style.color = 'var(--destructive)'
        document.body.append(expected)
        const color = getComputedStyle(expected).color
        expected.remove()
        return style.borderColor === color && style.boxShadow !== 'none'
      })
      assert.ok(await field.evaluate(el => document.activeElement === el))
    }
    await checkErrorFocus(draftKey)
    await draftKey.fill('author')
    assert.equal(await draftKey.getAttribute('aria-invalid'), 'false')
    await page.keyboard.press('Tab')
    await page.getByLabel('New property value').fill('Cancel me')
    await page.keyboard.press('Escape')
    await page.getByLabel('New property name').waitFor({ state: 'detached' })
    await checkBlock('---\nstatus: Draft\n---\nBody')
    assert.ok(await page.getByRole('button', {name:'Reorder status'}).isDisabled())
    await page.locator('.cm-property-row').hover()
    await page.locator('.cm-property-actions').click()
    assert.ok(await page.getByRole('menuitem', { name: 'Move up', exact: true }).isDisabled())
    assert.ok(await page.getByRole('menuitem', { name: 'Move down', exact: true }).isDisabled())
    await press('Escape')
    await page.locator('.cm-property-type').click()
    await page.getByRole('menuitem', { name: 'Date', exact: true }).click()
    await page.getByPlaceholder('YYYY-MM-DD').fill('2026-12-25')
    await press('Enter')
    await checkBlock('---\nstatus: 2026-12-25\n---\nBody')
    await page.locator('.cm-property-row').hover()
    await page.locator('.cm-property-actions').click()
    await page.getByRole('menuitem', { name: 'Remove property' }).click()
    await checkBlock('Body')
    assert.equal(await page.locator('.cm-properties').count(), 0)
    await page.evaluate(() => window.block.addProperty())
    await page.getByLabel('New property name').pressSequentially('tags')
    await press('Tab')
    await page.keyboard.type('alpha')
    await press('Enter')
    await page.getByLabel('Add to tags').waitFor()
    await page.keyboard.type('beta')
    await press('Enter')
    await checkBlock('---\ntags: ["alpha","beta"]\n---\nBody')
    await press('Backspace')
    await checkBlock('---\ntags: ["alpha"]\n---\nBody')
    await closeBlock()
    await startBlock('---\none: 1\ntwo: 2\n---\nBody')
    const propertyRows = page.locator('.cm-property-row')
    const firstGrip = page.getByRole('button', {name:'Reorder one'})
    const lastGrip = page.getByRole('button', {name:'Reorder two'})
    assert.equal(await propertyRows.first().locator('.cm-property-type svg').getAttribute('data-symbol'), 'hashtag')
    await page.locator('.cm-property-title').press('ArrowDown')
    assert.ok(await propertyRows.first().evaluate(row => row.contains(document.activeElement)))
    await page.locator('.cm-property-add').press('ArrowUp')
    assert.ok(await propertyRows.last().evaluate(row => row.contains(document.activeElement)))
    const topRule = () => propertyRows.first().evaluate(row => {
      const group = row.parentElement
      const style = getComputedStyle(group)
      return { top: group.getBoundingClientRect().top, width: style.borderTopWidth, style: style.borderTopStyle }
    })
    const ruleBeforeDrag = await topRule()
    const dragDown = async () => {
      await firstGrip.hover()
      await page.mouse.down()
      const box = await lastGrip.boundingBox()
      await page.mouse.move(box.x + 8, box.y + 11, {steps: 5})
      await page.locator('.cm-property-row[data-dragging]').waitFor()
      await page.waitForFunction(() => document.querySelector('.cm-properties').style.getPropertyValue('--drop-top') !== '')
    }
    await dragDown()
    assert.deepEqual(await topRule(), { ...ruleBeforeDrag, width: '1px', style: 'solid' }, 'The top border stays in place while the first row moves')
    await press('Escape')
    await page.mouse.up()
    await checkBlock('---\none: 1\ntwo: 2\n---\nBody')
    await dragDown()
    await page.mouse.up()
    await checkBlock('---\ntwo: 2\none: 1\n---\nBody')
    assert.deepEqual(await topRule(), ruleBeforeDrag)
    await firstGrip.press('ArrowUp')
    await checkBlock('---\none: 1\ntwo: 2\n---\nBody')
    await propertyRows.first().hover()
    await propertyRows.first().locator('.cm-property-actions').click()
    await page.getByRole('menuitem', { name: 'Move down' }).click()
    await checkBlock('---\ntwo: 2\none: 1\n---\nBody')
    await page.locator('[role=menu]').waitFor({state:'detached'})
    await press('ControlOrMeta+z')
    await checkBlock('---\none: 1\ntwo: 2\n---\nBody')
    await press('ControlOrMeta+Shift+KeyZ')
    await checkBlock('---\ntwo: 2\none: 1\n---\nBody')
    await closeBlock()
    await page.evaluate(() => { window.block = window.documentFixture('---\none: A\nstatus: Draft\nthree: C\nfour: D\n---\n' + 'Body\n'.repeat(60)) })
    const scrollPosition = () => page.locator('.cm-scroller').evaluate(async el => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return el.scrollTop
    })
    await page.locator('.cm-property-add').waitFor()
    assert.equal(await scrollPosition(), 0, 'Opening a long note keeps Properties visible')
    await page.getByLabel('status', {exact:true}).fill('Review')
    await press('Enter')
    assert.equal(await scrollPosition(), 0, 'Committing a field keeps the top of the note visible')
    await page.locator('.cm-property-title').click()
    await scrollPosition()
    await page.locator('.cm-property-title').click()
    assert.equal(await scrollPosition(), 0, 'Expanding Properties preserves the top of the note')
    await page.locator('.cm-scroller').evaluate(el => { el.scrollTop = 60 })
    await page.getByLabel('status', {exact:true}).fill('Published')
    await page.locator('.cm-property-add').click()
    assert.equal(await scrollPosition(), 60)
    await page.getByLabel('New property name').fill('author')
    await press('Tab')
    await page.getByLabel('New property value').fill('Alice')
    await page.locator('.cm-property-add').click()
    await page.getByLabel('author', {exact:true}).waitFor()
    assert.equal(await scrollPosition(), 60)
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'New property name')
    await press('Escape')
    assert.equal(await scrollPosition(), 60)
    await closeBlock()
    const tallHeader = '---\n' + Array.from({ length: 22 }, (_, i) => 'field' + i + ': value\n').join('') + '---\n' + 'Body\n'.repeat(180)
    for (const size of [{ width: 375, height: 580 }, viewportSize]) {
      await page.setViewportSize(size)
      await startBlock(tallHeader)
      await scrollPosition()
      await page.evaluate(() => window.block.addProperty())
      const draft = page.getByLabel('New property name')
      const visibleDraft = async () => {
        await draft.waitFor()
        await scrollPosition()
        const metrics = await draft.evaluate(input => {
          const row = input.closest('.cm-property-row').getBoundingClientRect()
          const pane = input.closest('.cm-scroller').getBoundingClientRect()
          return [document.activeElement === input, row.top - pane.top, pane.bottom - row.bottom]
        })
        assert.ok(metrics[0] && metrics[1] >= -1 && metrics[2] >= -1, 'Off-screen draft ' + JSON.stringify(metrics))
      }
      await visibleDraft()
      await press('Escape')
      await page.locator('.cm-property-add').click()
      await visibleDraft()
      await closeBlock()
    }
    const selectionErrors = []
    const recordError = error => selectionErrors.push(error.message)
    page.on('pageerror', recordError)
    await startBlock('---\ndue: 2025-12-04T15:47:12\n---\nBody')
    await page.getByLabel('Type of due, Date and time').click()
    await page.getByRole('menuitem', {name: 'Date', exact: true}).click()
    const clickBody = () => page.locator('.cm-line').last().click({position: {x: 1, y: 8}})
    await clickBody()
    await page.keyboard.type('X')
    await checkBlock('---\ndue: 2025-12-04T15:47:12\n---\nXBody')
    await page.getByPlaceholder('YYYY-MM-DD').fill('')
    await clickBody()
    await page.keyboard.type('Y')
    await checkBlock('---\ndue: ""\n---\nYXBody')
    await page.getByLabel('Type of due, Date and time').waitFor()
    page.off('pageerror', recordError)
    assert.deepEqual(selectionErrors, [])
    await closeBlock()
    await startBlock('---\ndue: 2026-04-20\n---\nBody')
    await page.getByPlaceholder('YYYY-MM-DD').fill('2026-04-25')
    await press('Alt+ArrowDown')
    await page.waitForFunction(() => document.activeElement.hasAttribute('data-day'))
    await clickBody()
    await checkBlock('---\ndue: 2026-04-25\n---\nBody')
    await closeBlock()
    const dated = '---\ndue: 2026-12-25T17:15:36\n---\nFirst line\nNext'
    await startBlock(dated)
    const hoverBackground = async selector => {
      const field = page.locator(selector)
      await field.hover()
      return field.evaluate(async el => {
        await Promise.all(el.getAnimations().map(animation => animation.finished))
        return getComputedStyle(el).backgroundColor
      })
    }
    const ghost = await hoverBackground('.cm-property-add')
    assert.equal(await hoverBackground('.cm-property-type'), ghost)
    assert.equal(await hoverBackground('.cm-property-actions'), ghost)
    const fieldHover = await hoverBackground('.cm-property-name')
    assert.equal(await hoverBackground('.cm-property-value input[aria-haspopup=dialog]'), fieldHover)
    assert.equal(await hoverBackground('.cm-property-value input[type=time]'), fieldHover)
    await press('ArrowUp')
    const macKeys = await page.evaluate(() => /Mac/.test(navigator.platform))
    await press(macKeys ? 'Meta+ArrowRight' : 'End')
    assert.equal(await page.evaluate(() => window.block.head()), dated.indexOf('\nNext'))
    await press(macKeys ? 'Meta+ArrowLeft' : 'Home')
    assert.equal(await page.evaluate(() => window.block.head()), dated.indexOf('First'))
    await press('ArrowUp')
    const due = page.getByRole('textbox', {name: 'due', exact: true})
    assert.ok(await due.evaluate(el => el === document.activeElement))
    const time = page.getByLabel('due time', {exact:true})
    await page.getByRole('dialog', {name: 'due'}).waitFor()
    await press('Tab')
    assert.ok(await time.evaluate(el => el === document.activeElement))
    await page.getByRole('dialog', {name: 'due'}).waitFor({state: 'detached'})
    await time.fill('19:15:36')
    await press('Escape')
    await time.blur()
    assert.equal(await time.inputValue(), '17:15:36')
    await checkBlock(dated)
    await due.fill('2026-02-30')
    await checkErrorFocus(due)
    await press('Escape')
    await checkBlock(dated)
    assert.equal(await due.inputValue(), '2026-12-25')
    await due.click()
    await page.getByRole('dialog', {name: 'due'}).waitFor()
    await press('Alt+ArrowDown')
    await page.waitForFunction(() => document.activeElement.hasAttribute('data-day'))
    assert.equal(await page.getByRole('dialog').locator('input, button:has-text("Apply")').count(), 0)
    await press('ArrowRight')
    await press('Enter')
    await checkBlock(dated.replace('12-25', '12-26'))
    await page.getByRole('dialog', {name: 'due'}).waitFor({state:'detached'})
    assert.ok(await due.evaluate(el => el === document.activeElement))
    await page.evaluate(() => window.block.undo())
    await checkBlock(dated)
    await time.fill('19:15:36')
    await time.blur()
    await checkBlock(dated.replace('17:15', '19:15'))
    await due.fill('2027-01-01')
    await press('Enter')
    await checkBlock(dated.replace('2026-12-25T17:15', '2027-01-01T19:15'))
    await closeBlock()
    const headerText = '---\nstatus: Draft\n---\n'
    await startBlock(headerText + '## Assumptions\nBody')
    const focusedLabel = () => page.evaluate(() => document.activeElement.getAttribute('aria-label'))
    await press('ArrowUp')
    await press('ArrowUp')
    assert.equal(await focusedLabel(), 'status')
    await press('ArrowUp')
    assert.equal(await focusedLabel(), 'Properties')
    await press('ArrowDown')
    assert.equal(await focusedLabel(), 'status')
    await press('ArrowDown')
    assert.ok(await page.evaluate(() => document.activeElement.matches('.cm-content')))
    await press('Shift+Tab')
    assert.equal(await focusedLabel(), 'status')
    await press('ArrowDown')
    await press('Tab')
    assert.equal(await focusedLabel(), 'Properties')
    await press('Enter')
    await press('ArrowDown')
    await press('ArrowUp')
    assert.equal(await focusedLabel(), 'Properties')
    await press('Enter')
    await press('ArrowDown')
    await press('ArrowDown')
    for (const key of ['Shift+ArrowUp', 'ControlOrMeta+Home']) {
      await press(key)
      assert.ok(await page.evaluate(() => window.block.head()) >= headerText.length, key)
    }
    await page.getByLabel('status', {exact:true}).fill('Published')
    await press('Enter')
    await page.waitForFunction(() => document.activeElement.matches('.cm-content'))
    await press('ControlOrMeta+z')
    await checkBlock(headerText + '## Assumptions\nBody')
    await press('ControlOrMeta+Shift+KeyZ')
    await checkBlock(headerText.replace('Draft', 'Published') + '## Assumptions\nBody')
    await closeBlock()
    await startBlock(headerText + 'A long first line '.repeat(16))
    await press('ArrowUp')
    assert.ok(await page.evaluate(() => document.activeElement.matches('.cm-content')))
    await closeBlock()
    await startBlock('$$x^2$$\n\nEnd')
    await page.locator('.cm-rendered-DisplayMath math').click()
    await page.locator('.cm-rendered-DisplayMath math').waitFor()
    await press('Shift+ArrowRight')
    assert.ok(await page.locator('.cm-line').first().innerText().then(text => text.includes('$$x^2$$')))
    await checkBlock('$$x^2$$\n\nEnd')
    await closeBlock()

    for (const markdown of [false, true]) {
      await startBlock('')
      if (markdown) await page.evaluate(() => window.block.sourceMode())
      await page.keyboard.type('hello')
      await press('ControlOrMeta+a')
      await press('ControlOrMeta+b')
      await checkBlock('**hello**')
      await press('ControlOrMeta+z')
      await checkBlock('hello')
      await press('ControlOrMeta+Shift+KeyZ')
      await checkBlock('**hello**')
      await closeBlock()
    }
    await startBlock('')
    await page.keyboard.type('hello')
    await press('ControlOrMeta+a')
    await press('ControlOrMeta+b')
    await page.keyboard.type('!')
    await press('ControlOrMeta+z')
    await checkBlock('**hello**')
    await press('ControlOrMeta+z')
    await checkBlock('hello')
    await closeBlock()

    for (const [key, marker] of [['b','**'], ['i','*'], ['Shift+x','~~']]) {
      await startBlock('Review ', 'bubble')
      await press('ControlOrMeta+a')
      await press('ControlOrMeta+' + key)
      await press('ArrowRight')
      await press('ArrowRight') // Cross the trailing space outside the formatted word.
      await page.keyboard.type('!')
      await checkBlock(marker + 'Review' + marker + ' !')
      await closeBlock()
      await startBlock('Start ')
      await press('ControlOrMeta+' + key)
      await checkBlock('Start ')
      await page.keyboard.type('two words')
      await checkBlock('Start ' + marker + 'two words' + marker)
      await press('Enter')
      await page.keyboard.type('plain')
      await checkBlock('Start ' + marker + 'two words' + marker + '\nplain')
      await closeBlock()
    }
    for (const [source, label, key, expected] of [
      ['*word*', 'word', 'b', '***word***'],
      ['**word**', 'word', 'i', '***word***'],
      ['**one**two', 'two', 'b', '**onetwo**'],
      ['[word](https://a.b)', 'word', 'b', '[**word**](https://a.b)'],
      ['**[word](url)**', 'word', 'i', '[***word***](url)'],
      ['[**word**](url)', 'word', 'b', '[word](url)'],
      ['[[page|word]]', 'word', 'i', '[[page|*word*]]'],
      ['[[word]]', 'word', 'b', '[[word|**word**]]'],
      ['`**foo**`', '**foo**', 'clear', '\\*\\*foo\\*\\*'],
    ]) {
      await startBlock(source, 'bubble')
      await press('Home')
      const offset = source === '**one**two' ? 3 : 0
      for (let i = 0; i < offset; i++) await press('ArrowRight')
      for (let i = 0; i < label.length; i++) await press('Shift+ArrowRight')
      if (key === 'clear') await page.getByRole('button', {name: 'Clear inline formatting'}).click()
      else await press('ControlOrMeta+' + key)
      assert.equal(await page.locator('.cm-content').innerText(), source === '**one**two' ? 'onetwo' : label)
      await checkBlock(expected)
      if (key !== 'clear') {
        await press('ArrowRight')
        await page.keyboard.type('!')
        await checkBlock(expected + '!')
      }
      await closeBlock()
    }

    for (const [source, result] of [
      ['[**one two**](https://example.org)', '[one **two**](https://example.org)'],
      ['**[one two](https://example.org)**', '[one **two**](https://example.org)'],
      ['[[Page|**one two**]]', '[[Page|one **two**]]'],
    ]) {
      await startBlock(source, 'bubble')
      await press('Home')
      for (let i = 0; i < 3; i++) await press('Shift+ArrowRight')
      const bold = page.getByRole('button', { name: 'Bold', exact: true })
      await bold.waitFor()
      assert.equal(await bold.getAttribute('aria-pressed'), 'true')
      assert.equal(await page.getByLabel('Link destination').inputValue(), source.startsWith('[[') ? 'Page' : 'https://example.org')
      await bold.click()
      await checkBlock(result)
      assert.equal(await page.locator('.cm-content .tok-strong').innerText(), 'two')
      await press('ControlOrMeta+z')
      await checkBlock(source)
      await closeBlock()
    }

    await startBlock('[***word***](https://example.org)', 'bubble')
    await press('ControlOrMeta+a')
    await press('ControlOrMeta+k')
    const linkField = page.getByLabel('Link destination')
    await linkField.fill('https://example.net')
    await press('Enter')
    await checkBlock('[***word***](https://example.net)')
    await closeBlock()

    await startBlock('Intro\n\nword', 'bubble')
    for (let i = 0; i < 4; i++) await press('Shift+ArrowLeft')
    await press('ControlOrMeta+k')
    await linkField.fill('https://example.org/new')
    await page.evaluate(() => window.block.replaceFromPeer(0, 0, 'New '))
    await checkBlock('New Intro\n\nword')
    assert.equal(await linkField.inputValue({ timeout: 1500 }), 'https://example.org/new')
    await linkField.press('Enter')
    await checkBlock('New Intro\n\n[word](https://example.org/new)')
    await closeBlock()

    await startBlock('# Title\n- First\n- Second')
    await press('ControlOrMeta+a')
    await press('ControlOrMeta+b')
    await checkBlock('# **Title**\n- **First**\n- **Second**')
    await press('ControlOrMeta+z')
    await checkBlock('# Title\n- First\n- Second')
    await closeBlock()

    await startBlock('**word**')
    await page.evaluate(() => window.block.sourceMode())
    await press('Home')
    await press('ArrowRight')
    await press('ControlOrMeta+i')
    await checkBlock('**word**')
    await press('ArrowRight')
    for (let i = 0; i < 4; i++) await press('Shift+ArrowRight')
    await press('ControlOrMeta+i')
    await checkBlock('***word***')
    await press('ControlOrMeta+i')
    await checkBlock('**word**')
    await closeBlock()

    await startBlock('word', 'bubble')
    for (let i = 0; i < 4; i++) await press('Shift+ArrowLeft')
    const formatButton = name => page.getByRole('button', { name, exact: true })
    for (const [label, expected, active] of [
      ['Bold', '**word**', true],
      ['Italic', '***word***', true],
      ['Bold', '*word*', false],
      ['Italic', 'word', false],
    ]) {
      await formatButton(label).click()
      await checkBlock(expected)
      assert.equal(await page.evaluate(() => window.block.head()), expected.indexOf('word'))
      assert.equal(await formatButton(label).getAttribute('aria-pressed'), String(active))
    }
    await press('ControlOrMeta+b')
    await press('ArrowLeft')
    await page.keyboard.type('!')
    await checkBlock('!**word**')
    await closeBlock()

    await startBlock('prefix')
    await press('ControlOrMeta+i')
    await page.keyboard.type('word')
    await checkBlock('prefix*word*')
    await press('ControlOrMeta+i')
    await page.keyboard.type('end')
    await checkBlock('prefix*word*end')
    await closeBlock()

    await startBlock('_first_ *second* file_name')
    assert.deepEqual(await page.locator('.cm-content .tok-emphasis').allTextContents(), ['first', 'second'])
    await closeBlock()

    await startBlock('- [ ] Review')
    await press('ControlOrMeta+Shift+l')
    await checkBlock('- [x] Review')
    await page.evaluate(() => window.block.sourceMode())
    await press('ControlOrMeta+Shift+l')
    await checkBlock('- [ ] Review')
    await closeBlock()

    await startBlock('Review', 'bubble')
    await press('ControlOrMeta+a')
    await press('ControlOrMeta+Shift+x')
    await checkBlock('~~Review~~')
    await press('ControlOrMeta+a')
    await press('ControlOrMeta+Shift+x')
    await checkBlock('Review')
    await press('ControlOrMeta+a')
    await press('ControlOrMeta+k')
    const destination = page.getByLabel('Link destination')
    await destination.waitFor()
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Link destination')
    await destination.fill('https://example.org')
    await press('Enter')
    await checkBlock('[Review](https://example.org)')
    await press('Enter')
    await checkBlock('[Review](https://example.org)\n')
    await destination.waitFor({state:'hidden'})
    await closeBlock()

    await startBlock('Body text here', 'comment')
    const draft = page.getByPlaceholder('Add a comment...')
    await draft.fill('Unsent reply')
    await page.evaluate(() => window.block.remote())
    await checkBlock('Remote\r\nBody text here')
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await draft.inputValue(), 'Unsent reply')
    assert.ok(await draft.evaluate(el => document.activeElement === el))
    await page.evaluate(() => window.block.deleteAnchor())
    await checkBlock('Remote\r\nBody  here')
    assert.equal(await draft.inputValue(), 'Unsent reply')
    await page.evaluate(() => window.block.remountComments())
    assert.equal(await draft.inputValue(), 'Unsent reply')
    await closeBlock()

    await startBlock('Line of text\n'.repeat(3000), 'bubble')
    await press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
    await page.waitForFunction(() => {
      const menu = document.querySelector('.cm-editorBubbleMenu')?.getBoundingClientRect()
      const viewport = document.querySelector('.cm-scroller').getBoundingClientRect()
      return menu?.height && menu.top >= viewport.top && menu.bottom <= viewport.bottom
    })
    await press('Escape')
    await page.locator('.cm-editorBubbleMenu').waitFor({ state: 'detached' })
    await closeBlock()

    await startBlock('# Overview\n\n## Getting started\n\nSee ', 'wiki')
    await page.keyboard.type('[[#')
    const gettingStarted = page.getByRole('option', { name: /Getting started/ })
    await page.mouse.move(10, 500)
    await gettingStarted.hover()
    assert.equal(await gettingStarted.getAttribute('aria-selected'), 'true')
    await press('ArrowUp')
    assert.equal(await gettingStarted.getAttribute('aria-selected'), 'false')
    await page.keyboard.type('get')
    await press('Enter')
    await checkBlock('# Overview\n\n## Getting started\n\nSee [[#Getting started]]')
    await closeBlock()

    for (const tail of ['See [[Page#Section|Setup]]', 'See [[Page]]']) {
      const prefix = '## Getting started\n\n'
      await startBlock(prefix + tail, 'wiki')
      await page.evaluate(() => window.block.sourceMode())
      await press('Home')
      await page.keyboard.type('[[#get')
      await page.getByRole('option', { name: /Getting started/ }).waitFor()
      await press('Enter')
      await checkBlock(prefix + '[[#Getting started]]' + tail)
      await closeBlock()
    }

    await startBlock('## Getting started\n\nSee [[#|Details]]', 'wiki')
    await page.evaluate(() => window.block.sourceMode())
    for (const _ of '|Details]]') await press('ArrowLeft')
    await page.keyboard.type('get')
    await page.getByRole('option', { name: /Getting started/ }).waitFor()
    await press('Enter')
    await checkBlock('## Getting started\n\nSee [[#Getting started|Details]]')
    await closeBlock()

    async function openLinkField(prefix = '') {
      await startBlock(prefix + 'Read', 'headings')
      await press('Shift+Home')
      await press('ControlOrMeta+k')
    }

    const localHeadings = '## Setup advanced\n## Setup\n\n'
    const browseHeadings = page.getByRole('option', { name: 'Link to heading…', exact: true })
    const otherPage = page.getByRole('option', { name: 'Other page', exact: true })
    const thisNote = page.getByRole('option', { name: 'This note', exact: true })
    const searchWorkspace = page.getByRole('option', { name: 'Search workspace', exact: true })
    const linkedHeading = '# [[Folder/| | | --- | --- | Data|Report]]\n\n'
    await startBlock(linkedHeading, 'headings')
    await page.keyboard.type('[[#')
    const report = page.getByRole('option', { name: /Report/ })
    assert.equal(await report.locator('svg').getAttribute('data-symbol'), 'hash')
    assert.doesNotMatch(await report.innerText(), /Data|---/)
    await press('Enter')
    await checkBlock(linkedHeading + '[[#Report]]')
    await closeBlock()

    await startBlock(localHeadings, 'headings')
    await page.keyboard.type('[[')
    await browseHeadings.waitFor()
    assert.equal(await otherPage.locator('button').count(), 0)
    await press('ArrowUp')
    assert.equal(await browseHeadings.getAttribute('id'), await page.locator('.cm-content').getAttribute('aria-activedescendant'))
    await press('Enter')
    await thisNote.waitFor()
    await checkBlock(localHeadings + '[[')
    await press('Escape')
    await browseHeadings.click()
    await page.getByRole('option', { name: 'Back to links' }).click()
    await browseHeadings.click()
    await thisNote.click()
    await checkBlock(localHeadings + '[[#')
    await page.getByRole('option', { name: /Setup advanced/ }).click()
    await checkBlock(localHeadings + '[[#Setup advanced]]')
    await closeBlock()

    await startBlock('See ', 'headings')
    await page.keyboard.type('[[Oth')
    await browseHeadings.click()
    await otherPage.click()
    await checkBlock('See [[Other page#')
    await page.waitForFunction(() => window.block.releaseHeadings())
    await page.getByRole('option', { name: /Setup advanced/ }).click()
    await checkBlock('See [[Other page#Setup advanced]]')
    await closeBlock()

    await openLinkField(localHeadings)
    await destination.press('ArrowUp')
    await browseHeadings.waitFor()
    await destination.press('Enter')
    await thisNote.waitFor()
    await destination.press('ArrowDown')
    await destination.press('Enter')
    await page.getByRole('option', { name: /Setup advanced/ }).waitFor()
    await destination.press('ArrowDown')
    await destination.press('Enter')
    await checkBlock(localHeadings + '[[#Setup advanced|Read]]')
    await closeBlock()

    await openLinkField()
    await destination.fill('Oth')
    await browseHeadings.waitFor()
    assert.equal(await otherPage.locator('button').count(), 0)
    await destination.press('ArrowUp')
    await destination.press('Enter')
    await searchWorkspace.waitFor()
    await destination.press('Escape')
    await browseHeadings.waitFor()
    assert.equal(await destination.inputValue(), 'Oth')
    await browseHeadings.click()
    await searchWorkspace.click()
    assert.equal(await destination.inputValue(), '##')
    await checkBlock('Read')
    await page.getByRole('option', { name: /Workspace section/ }).click()
    await checkBlock('[[Other page#Workspace section|Read]]')
    await closeBlock()

    await startBlock(localHeadings, 'headings')
    await page.keyboard.type('[[#Setup')
    await press('Enter')
    await checkBlock(localHeadings + '[[#Setup]]')
    await closeBlock()

    await startBlock('See ', 'headings')
    await page.keyboard.type('[[Other#Setup')
    await page.getByText('Loading headings…').waitFor()
    await press('Enter')
    await checkBlock('See [[Other page#Setup')
    await page.waitForFunction(() => window.block.releaseHeadings())
    await page.getByRole('option').first().waitFor()
    await press('Enter')
    await checkBlock('See [[Other page#Setup]]')
    await closeBlock()

    // The open combobox limits the accessibility tree to its input and options.
    const setLink = page.getByRole('button', { name: 'Set link', includeHidden: true })
    const archivedNote = page.getByRole('option', { name: /Road map.*Archive/ })
    for (const archived of [false, true]) {
      await startBlock('See ', 'headings')
      await page.keyboard.type('[[Road map')
      if (archived) await press('ArrowDown')
      await press('#')
      await press('Enter')
      await checkBlock(archived ? 'See [[Archive/Road map#Archived]]' : 'See [[Road map#Current]]')
      await closeBlock()
    }

    await startBlock('See ', 'headings')
    await page.keyboard.type('[[')
    await browseHeadings.click()
    await page.keyboard.type('No such note')
    assert.equal(await page.locator('.cm-content').getAttribute('aria-activedescendant'), null)
    await press('Enter')
    await checkBlock('See [[No such note')
    await press('ArrowDown')
    await press('Enter')
    await checkBlock('See [[#')
    await closeBlock()

    async function tryMissingHeading(query) {
      await openLinkField()
      await destination.press('ArrowDown')
      await browseHeadings.click()
      await page.keyboard.type(query)
      await destination.press('Enter')
      assert.equal(await destination.inputValue(), query)
      assert.ok(await setLink.isDisabled())
    }

    await tryMissingHeading('No such note')
    await destination.fill('https://example.org/docs#setup')
    await destination.press('Enter')
    await checkBlock('[Read](https://example.org/docs#setup)')
    await closeBlock()

    await tryMissingHeading('Road mapx')
    await destination.press('Backspace')
    await destination.press('Enter')
    assert.equal(await destination.inputValue(), 'Road map#')
    await page.getByRole('option', { name: /Current/ }).click()
    await checkBlock('[[Road map#Current|Read]]')
    await closeBlock()

    await openLinkField()
    await destination.fill('Road')
    await archivedNote.hover()
    await setLink.click()
    await checkBlock('[[Archive/Road map|Read]]')
    await press('Shift+ArrowLeft')
    await destination.click()
    await browseHeadings.click()
    await archivedNote.hover()
    await setLink.click()
    assert.equal(await destination.inputValue(), 'Archive/Road map#')
    await page.getByRole('option', { name: /Archived/ }).click()
    await checkBlock('[[Archive/Road map#Archived|Read]]')
    await closeBlock()

    for (const action of ['Enter', 'checkmark', 'ArrowDown']) {
      await openLinkField(localHeadings)
      await destination.fill(action === 'Enter' ? '#Setup' : '#Set')
      await page.getByRole('option').first().waitFor()
      if (action === 'Enter') await destination.press('Enter')
      else {
        if (action === 'ArrowDown') await destination.press('ArrowDown')
        await setLink.click()
      }
      const label = action === 'checkmark' ? 'Setup advanced' : 'Setup'
      await checkBlock(localHeadings + '[[#' + label + '|Read]]')
      await closeBlock()
    }

    await page.setViewportSize({ width: 320, height: 350 })
    const aboveLink = 'Paragraph\n'.repeat(16)
    await openLinkField(aboveLink)
    await destination.fill('Other')
    const checkVisibleRow = async () => page.waitForFunction(() => {
      const list = document.querySelector('[data-slot=combobox-list]')
      const bounds = list?.getBoundingClientRect()
      const row = list?.querySelector('[role=option]')?.getBoundingClientRect()
      return bounds && row && row.height >= 24 && row.top >= Math.max(0, bounds.top) &&
        row.bottom <= Math.min(innerHeight, bounds.bottom) && bounds.left >= 0 && bounds.right <= innerWidth
    })
    await checkVisibleRow()
    await destination.press('ArrowDown')
    await destination.press('#')
    assert.equal(await destination.inputValue(), 'Other page#')
    await page.getByText('Loading headings…').waitFor()
    assert.ok(await setLink.isDisabled())
    await destination.press('Enter')
    await checkBlock(aboveLink + 'Read')
    await page.waitForFunction(() => window.block.releaseHeadings())
    await checkVisibleRow()
    await destination.press('Enter')
    await checkBlock(aboveLink + 'Read')
    await destination.fill('Other page#Setup')
    await page.waitForFunction(() => window.block.releaseHeadings())
    await page.getByRole('option').first().waitFor()
    await destination.press('Enter')
    await checkBlock(aboveLink + '[[Other page#Setup|Read]]')
    await closeBlock()
    await page.setViewportSize(viewportSize)

    for (const alias of ['', '|Setup']) {
      await startBlock(`See [[Basecoat MCP#Getting started${alias}]]`, 'bubble')
      await press('Shift+ArrowLeft')
      await destination.waitFor()
      assert.equal(await destination.inputValue(), 'Basecoat MCP#Getting started')
      await destination.fill('Basecoat MCP#Install')
      await destination.press('Enter')
      await checkBlock(`See [[Basecoat MCP#Install${alias}]]`)
      assert.equal(await page.locator('.cm-wikilink-target').innerText(), alias ? 'Setup' : 'Basecoat MCP#Install')
      await closeBlock()
    }

    const deepTarget = 'Nested folder/'.repeat(10) + 'Guide#Installation'
    await startBlock('See [[' + deepTarget + '|Setup]]', 'bubble')
    await press('Shift+ArrowLeft')
    await destination.waitFor()
    assert.equal(await destination.inputValue(), deepTarget)
    await destination.evaluate(async input => {
      const animations = input.closest('.cm-editorBubbleMenu').getAnimations({ subtree: true })
      await Promise.allSettled(animations.map(animation => animation.finished))
    })
    assert.ok(await destination.evaluate(input => input.scrollLeft + input.clientWidth >= input.scrollWidth - 1))
    await closeBlock()

    for (const [trigger, result] of [['/link', '[label](https://example.com)'], ['[[Pag', '[[Page]]']]) {
      await startBlock('- [ ] Read ', 'wiki')
      await page.keyboard.type(trigger)
      await page.getByRole('option').first().waitFor()
      await press('Enter')
      await checkBlock('- [ ] Read ' + result)
      await press('ControlOrMeta+z')
      await checkBlock('- [ ] Read ' + trigger)
      await press('ControlOrMeta+Shift+KeyZ')
      await checkBlock('- [ ] Read ' + result)
      await closeBlock()
    }

    const flow = ['# Heading', 'First', 'Second  ', 'Hard break', '## Next', '', 'Body', '- One', '- Two', '', 'End', '```', 'code', '```', 'After'].join('\n')
    await startBlock(flow)
    const spacing = () => page.locator('.cm-content > .cm-line').evaluateAll(lines => lines.map(line => {
      const style = getComputedStyle(line)
      return [parseFloat(style.paddingTop), parseFloat(style.paddingBottom)]
    }))
    await page.locator('.cm-preview-heading').first().waitFor()
    const flowGaps = await spacing()
    for (const index of [0, 1, 2, 3, 4, 5, 6, 9, 10, 11]) assert.deepEqual(flowGaps[index], [0, 0])
    const blank = page.locator('.cm-content > .cm-line').nth(5)
    assert.ok(await blank.evaluate(line => line.getBoundingClientRect().height > 0))
    assert.deepEqual(flowGaps[7], flowGaps[8])
    await checkBlock(flow)
    await page.evaluate(() => window.block.sourceMode())
    assert.ok((await spacing()).every(([top, bottom]) => !top && !bottom))
    await checkBlock(flow)
    await closeBlock()
    const headings = '## First\n# Adjacent\nBody\n# Section\nBody\n### Subsection\nBody\n#### Detail'
    await startBlock(headings)
    await page.locator('.cm-preview-h4').waitFor()
    for (const gap of await spacing()) assert.deepEqual(gap, [0, 0])
    await checkBlock(headings)
    await closeBlock()
    for (const [source, marker, expected] of [
      ['**Title**', '# ', '# **Title**'],
      ['# **Title**', '## ', '## **Title**'],
      ['***Title***', '### ', '### ***Title***'],
      ['_Title_ and text', '## ', '## _Title_ and text'],
      ['~~Title~~', '# ', '# ~~Title~~'],
    ]) {
      await startBlock(source)
      await press('Home')
      await page.keyboard.type(marker)
      await checkBlock(expected)
      await page.locator('.cm-preview-h' + marker.trim().length).waitFor()
      await page.keyboard.type('New ')
      await checkBlock(expected.replace('Title', 'New Title'))
      await closeBlock()
    }
    for (const [source, marker, expected] of [
      ['# Title', '## ', '## Title'],
      ['### Title', '# ', '# Title'],
      ['# Title', '###### ', '###### Title'],
      ['# Title', '#tag ', '# #tag Title'],
      ['# Title', '####### ', '# ####### Title'],
      ['> # Title', '## ', '> ## Title'],
    ]) {
      await startBlock(source)
      await press('Home')
      await page.keyboard.type(marker)
      await checkBlock(expected)
      if (expected === '## Title') {
        await page.locator('.cm-preview-h2').waitFor()
        await press('ControlOrMeta+z')
        await checkBlock(source)
      }
      await closeBlock()
    }
    await startBlock('# Title')
    await page.evaluate(() => window.block.sourceMode())
    await press('Home')
    await page.keyboard.type('#')
    await checkBlock('## Title')
    await closeBlock()

    await startBlock('# Heading')
    await press('Enter')
    const nextLine = page.locator('.cm-content > .cm-line').nth(1)
    const lineTop = () => nextLine.evaluate(line => line.getBoundingClientRect().top)
    const emptyTop = await lineTop()
    assert.deepEqual((await spacing())[0], [0, 0])
    await page.keyboard.type('a')
    assert.equal(await lineTop(), emptyTop)
    await press('Backspace')
    assert.equal(await lineTop(), emptyTop)
    await checkBlock('# Heading\n')
    await closeBlock()
    for (const [marker, visible, next] of [
      ['# ', 'Title', null],
      ['## ', 'Title', null],
      ['- ', '•Title', '- '],
      ['1. ', '1.Title', '2. '],
      ['> ', 'Title', '> '],
      ['- [x] ', 'Title', '- [ ] '],
    ]) {
      await startBlock('')
      await page.keyboard.type(marker + 'Title')
      await checkBlock(marker + 'Title')
      const line = page.locator('.cm-content .cm-line').first()
      assert.equal(await line.textContent(), visible, marker)
      if (marker.includes('[x]')) assert.equal(await line.getByRole('checkbox').isChecked(), true)
      await press('Home')
      await page.keyboard.type('My ')
      await checkBlock(marker + 'My Title')
      await press('End')
      if (next) {
        await press('Enter')
        await checkBlock(marker + 'My Title\n' + next)
        await press('Enter')
        await checkBlock(marker + 'My Title\n')
        await press('ArrowUp')
      }
      await press('Home')
      await press('Backspace')
      await checkBlock('My Title' + (next ? '\n' : ''))
      await closeBlock()
    }
    const head = () => page.evaluate(() => window.block.head())
    for (const label of ['**word**', '_word_', '[word](page)', '[[page|word]]', '***word***', '`word`']) {
      const source = 'a ' + label + ' z'
      await startBlock(source)
      await press('Home')
      const inside = source.indexOf('word')
      const positions = [0, 1, 2, inside+1, inside+2, inside+3, source.length-2, source.length-1, source.length]
      for (const position of positions.slice(1)) {
        await press('ArrowRight')
        assert.equal(await head(), position, source)
      }
      for (const position of positions.slice(0,-1).reverse()) {
        await press('ArrowLeft')
        assert.equal(await head(), position, source)
      }
      await press('ArrowRight')
      await press('ArrowRight')
      await press('Shift+ArrowRight')
      assert.equal(await head(), inside+1)
      await closeBlock()
    }

    for (const [before, after] of [
      ['**word**', '**woXrd**'], ['*word*', '*woXrd*'], ['~~word~~', '~~woXrd~~'],
      ['`word`', '`woXrd`'], ['[word](page)', '[woXrd](page)'], ['[[page|word]]', '[[page|woXrd]]'],
    ]) {
      await startBlock(before)
      const line = page.locator('.cm-content .cm-line').first()
      await press('Home')
      for (let i = 0; i < 2; i++) {
        assert.equal(await line.innerText(), 'word', before)
        await press('ArrowRight')
      }
      await page.keyboard.type('X')
      await checkBlock(after)
      assert.equal(await line.innerText(), 'woXrd')
      await press('End')
      await press('Backspace')
      assert.equal(await line.innerText(), 'woXr')
      await checkBlock(after.replace('woXrd', 'woXr'))
      await page.evaluate(() => window.block.sourceMode())
      assert.equal(await line.innerText(), after.replace('woXrd', 'woXr'))
      await closeBlock()
    }
    await startBlock('')
    await page.keyboard.type('```')
    await checkBlock('```\n\n```')
    await page.keyboard.type('html')
    await checkBlock('```\nhtml\n```')
    await closeBlock()
    await startBlock('')
    await page.keyboard.type('```')
    await press('Backspace')
    await checkBlock('')
    assert.equal(await page.locator('.cm-code-language').count(), 0)
    await closeBlock()
    await startBlock('```js\nhello\nworld\n```')
    await press('ArrowUp')
    await press('ArrowUp')
    await press('Home')
    await press('Backspace')
    await checkBlock('hello\nworld')
    await closeBlock()
    for (const newline of ['\n', '\r\n']) {
      const code = ['```js', 'hello', '```'].join(newline)
      await startBlock(code)
      await press('ArrowUp')
      await press('End')
      await press('Enter')
      await press('Enter')
      await page.keyboard.type('outside')
      await checkBlock(code + newline + 'outside')
      await closeBlock()
    }
    await startBlock('')
    await page.keyboard.type('```')
    await press('Enter')
    await press('Enter')
    await checkBlock('')
    await closeBlock()
    await startBlock('~~~js\nhello\n~~~')
    await press('ArrowUp')
    await press('End')
    await press('Enter')
    await press('Shift+Enter')
    await page.keyboard.type('world')
    await checkBlock('~~~js\nhello\n\nworld\n~~~')
    await press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')
    await page.keyboard.type('outside')
    await checkBlock('~~~js\nhello\n\nworld\n~~~\noutside')
    await closeBlock()
    await startBlock('')
    await page.keyboard.type('```')
    await page.keyboard.type('hello')
    await press('Enter')
    await press('Enter')
    await checkBlock('```\nhello\n```\n')
    await press('Backspace')
    assert.equal(await page.evaluate(() => window.block.line()), 2)
    await page.keyboard.type('!')
    await checkBlock('```\nhello!\n```')
    await closeBlock()
    for (const newline of ['\n', '\r\n']) {
      const code = ['~~~js', 'one', 'two', '~~~'].join(newline)
      await startBlock(code + newline + 'After')
      await press('Home')
      await press('Backspace')
      assert.equal(await page.evaluate(() => window.block.line()), 3)
      await page.keyboard.type('!')
      await checkBlock(code.replace('two','two!') + newline + 'After')
      await closeBlock()
      await startBlock(code + newline)
      await press('Backspace')
      await checkBlock(code)
      assert.equal(await page.evaluate(() => window.block.line()), 3)
      await closeBlock()
    }
    const fenced = 'Before\n```lisp\nfirst\nsecond\n```\n\nAfter'
    await startBlock(fenced)
    const caretLine = () => page.evaluate(() => window.block.line())
    for (const expected of [6, 4, 3, 1]) {
      await press('ArrowUp')
      assert.equal(await caretLine(), expected)
    }
    for (const expected of [3, 4, 6]) {
      await press('ArrowDown')
      assert.equal(await caretLine(), expected)
    }
    await page.keyboard.type('outside')
    await checkBlock(fenced.replace('\n\nAfter', '\noutside\nAfter'))
    await closeBlock()
    const adjacent = '```lisp\nfirst\n```\n~~~js\nsecond\n~~~'
    await startBlock(adjacent)
    for (const [key, expected] of [['ArrowDown', 5], ['ArrowUp', 2], ['ArrowUp', 2], ['ArrowDown', 5]]) {
      await press(key)
      assert.equal(await caretLine(), expected)
    }
    await checkBlock(adjacent)
    await page.evaluate(() => window.block.sourceMode())
    await press('ArrowUp')
    assert.equal(await caretLine(), 4)
    await closeBlock()
    await startBlock('```html\n\n```')
    await press('ArrowUp')
    await page.keyboard.insertText('<h2 id="html">Hello</h2>')
    const htmlBlock = '```html\n<h2 id="html">Hello</h2>\n```'
    await checkBlock(htmlBlock)
    await page.getByRole('button',{name:'Code language, HTML'}).waitFor()
    await page.locator('.cm-content .tok-keyword').filter({hasText:'h2'}).first().waitFor()
    await page.locator('.cm-content .tok-property').filter({hasText:'id'}).first().waitFor()
    assert.doesNotMatch(await page.locator('.cm-content').innerText(), /```/)
    await page.evaluate(() => window.block.sourceMode())
    assert.equal(await page.locator('.cm-content').textContent(),htmlBlock.replaceAll('\n',''))
    await closeBlock()
    await startBlock('')
    await page.evaluate(() => window.block.sourceMode())
    await page.keyboard.type('```')
    await checkBlock('```\n\n```')
    await press('Enter')
    await page.keyboard.type('plain')
    await checkBlock('```\nplain\n```')
    await closeBlock()
    for (const markdown of [false, true]) {
      const below = '\nbody\n\n```ts\nconst existing = 1\n```'
      await startBlock(below)
      if (markdown) await page.evaluate(() => window.block.sourceMode())
      await page.locator('.cm-content .cm-line').first().click()
      await page.keyboard.type('```')
      await checkBlock('```\n\n```' + below)
      if (markdown) await press('Enter')
      await page.keyboard.type('new')
      await checkBlock('```\nnew\n```' + below)
      assert.equal(await page.locator('.cm-line.cm-fenced-code-line').filter({ hasText: 'body' }).count(), 0)
      await closeBlock()
    }
    await startBlock('Use ')
    await page.keyboard.type('```')
    await checkBlock('Use ```')
    await closeBlock()
    await startBlock('1. One\n2. Two\n3. Three\n4. [Docs](https://example.test) text')
    await page.evaluate(()=>window.block.sourceMode())
    await press('Enter')
    await page.keyboard.type('Five')
    const numbered = '1. One\n2. Two\n3. Three\n4. [Docs](https://example.test) text'
    await checkBlock(numbered+'\n5. Five')
    await press('Tab')
    await checkBlock(numbered+'\n   1. Five')
    await press('Enter')
    await page.keyboard.type('Six')
    await checkBlock(numbered+'\n   1. Five\n   2. Six')
    await press('Shift+Tab')
    await checkBlock(numbered+'\n   1. Five\n5. Six')
    await closeBlock()
    await startBlock('- [ ] Todo\n- [x] Done')
    await page.evaluate(()=>window.block.sourceMode())
    for (const row of await page.locator('.cm-content .cm-line').all()) {
      const colors = await row.locator('span').evaluateAll(nodes=>nodes.map(node=>getComputedStyle(node).color))
      assert.equal(colors[0],colors[1])
    }
    await closeBlock()
    await startBlock('- [ ] One\n\n- Bullet')
    await press('ArrowUp')
    await press('ArrowUp')
    await press('End')
    for (const label of ['Two', 'Three']) {
      await press('Enter')
      const emptyGap = await page.evaluate(() => window.block.taskGap())
      await page.keyboard.type(label)
      const filledGap = await page.evaluate(() => window.block.taskGap())
      assert.ok(emptyGap > 2 && Math.abs(emptyGap - filledGap) < 1, JSON.stringify({emptyGap, filledGap}))
    }
    await checkBlock('- [ ] One\n- [ ] Two\n- [ ] Three\n\n- Bullet')
    const tasks = page.locator('.cm-content input[type="checkbox"]')
    const gaps = await tasks.evaluateAll(items => {
      const tops = items.map(item => item.getBoundingClientRect().top)
      return [tops[1] - tops[0], tops[2] - tops[1]]
    })
    assert.ok(gaps.every(gap => gap > 0 && gap < 40), 'Task rows should be one line apart')
    await closeBlock()
    await startBlock('- Parent\r\n  - [X] First')
    await press('Enter')
    await page.keyboard.type('Next')
    await checkBlock('- Parent\r\n  - [X] First\r\n  - [ ] Next')
    await closeBlock()
    await startBlock('Before\n# After')
    await press('Home')
    await press('ArrowLeft')
    await page.keyboard.type('!')
    await checkBlock('Before!\n# After')
    await press('ArrowRight')
    await page.keyboard.type('New ')
    await checkBlock('Before!\n# New After')
    await closeBlock()
    for (const heading of ['## Title ##', 'Title\n===']) {
      await startBlock(heading)
      if (heading.includes('\n')) await press('ArrowUp')
      await press('Home')
      await press('Backspace')
      await checkBlock('Title')
      await closeBlock()
    }
    await startBlock('> - [x] Quoted')
    assert.equal(await page.locator('.cm-preview-quote').textContent(), 'Quoted')
    await press('Home')
    await press('Backspace')
    await checkBlock('> Quoted')
    await closeBlock()
    await startBlock('- Parent\n- Child')
    await press('Tab')
    await checkBlock('- Parent\n  - Child')
    await press('Shift+Tab')
    await checkBlock('- Parent\n- Child')
    await page.evaluate(() => window.block.sourceMode())
    assert.equal(await page.locator('.cm-content .cm-line').last().textContent(), '- Child')
    await closeBlock()
    const source = '---\r\ntitle: Roadmap\r\nnested:\r\n  value: keep\r\n---\r\n# Project\r\nBody'
    await page.evaluate(value => { window.windowsEditor = window.documentFixture(value) }, source)
    const equalBuffers = async expected => {
      assert.deepEqual(await page.evaluate(() => window.windowsEditor.read()), [expected, expected])
    }
    await equalBuffers(source)
    await page.evaluate(() => window.windowsEditor.focus())
    await page.keyboard.insertText(' edited')
    await equalBuffers(source + ' edited')
    await page.evaluate(() => { window.windowsEditor.sourceMode(); window.windowsEditor.undo() })
    await equalBuffers(source)
    await page.evaluate(() => { window.windowsEditor.remote(); window.windowsEditor.focus() })
    const incoming = source.replace('Body', 'Remote\r\nBody')
    await equalBuffers(incoming)
    await page.keyboard.press('Enter')
    await equalBuffers(incoming + '\r\n')
    await page.keyboard.press('Backspace')
    await equalBuffers(incoming)
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.insertText(' end')
    const changed = incoming.replace('Remote', 'Remote end')
    await equalBuffers(changed)
    await page.keyboard.press('Delete')
    await equalBuffers(changed.replace('end\r\nBody', 'endBody'))
    await page.evaluate(() => window.windowsEditor.close())
    const grid = '| Column | Column |\n| --- | --- |\n| Value | Value |'
    await page.evaluate(value => { window.grid = window.documentFixture(value) }, grid)
    const cell = page.locator('.md-table-cell')
    const gridCheck = async expected => {
      assert.deepEqual(await page.evaluate(() => window.grid.read()), [expected, expected])
      assert.doesNotMatch(await page.locator('.cm-content').innerText(), /\||---/)
    }
    await cell.nth(2).click()
    await page.keyboard.press('End')
    await page.keyboard.type(' edited')
    const edited = grid.replace('Value', 'Value edited')
    await gridCheck(edited)
    const gridLines = await cell.nth(2).evaluate(el => {
      const row = getComputedStyle(el.closest('.md-table-row'))
      const cell = getComputedStyle(el)
      return [row.borderTopColor, row.borderBottomColor, row.borderLeftColor, cell.borderRightColor, cell.boxShadow]
    })
    assert.deepEqual(gridLines, [...Array(4).fill(gridLines[0]), 'none'])
    const selectionInset = el => getComputedStyle(el, '::before').inset
    assert.equal(await cell.nth(2).evaluate(selectionInset), '-1px')
    const addRow = page.getByRole('button', { name: 'Add row' })
    const addColumn = page.getByRole('button', { name: 'Add column' })
    const corners = button => button.evaluate(el => ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft']
      .map(side => parseFloat(getComputedStyle(el)['border' + side + 'Radius']) > 0))
    assert.deepEqual(await corners(addRow), [true, true, true, true])
    assert.deepEqual(await corners(addColumn), [true, true, true, true])
    const firstCell = await cell.first().boundingBox()
    const endCell = await cell.last().boundingBox()
    const columnControl = await addColumn.boundingBox()
    const rowControl = await addRow.boundingBox()
    assert.ok(Math.abs(columnControl.y + columnControl.height - endCell.y - endCell.height) <= 1)
    assert.ok(Math.abs(columnControl.y - firstCell.y) <= 1)
    assert.ok(Math.abs(rowControl.x - firstCell.x) <= 1)
    assert.ok(Math.abs(rowControl.x + rowControl.width - endCell.x - endCell.width) <= 1)
    const borders = button => button.evaluate(el => ['Top','Right','Bottom','Left'].map(side => parseFloat(getComputedStyle(el)['border'+side+'Width'])))
    assert.deepEqual(await borders(addColumn),[1,1,1,1])
    assert.deepEqual(await borders(addRow),[1,1,1,1])
    for (const control of [addRow, addColumn]) {
      const centered = await control.evaluate(button => {
        const box = button.getBoundingClientRect()
        const icon = button.querySelector('svg').getBoundingClientRect()
        return Math.abs(icon.left + icon.right - box.left - box.right) <= 1 &&
          Math.abs(icon.top + icon.bottom - box.top - box.bottom) <= 1
      })
      assert.ok(centered, 'Center the plus within half a pixel on both axes')
    }
    const last = await cell.nth(3).boundingBox()
    assert.ok((await addRow.boundingBox()).y >= last.y + last.height - 1)
    assert.ok((await addColumn.boundingBox()).x >= last.x + last.width - 1)
    await cell.nth(2).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Select row' }).click()
    await page.getByRole('menu').waitFor({ state: 'hidden' })
    const selected = page.locator('.md-table-cell[aria-selected=true]')
    await page.addStyleTag({content: '.cm-editor { --editor-selection: rgb(16, 66, 92); --editor-caret: rgb(20, 174, 226) }'})
    const checkSelectionColor = async expectedEdges => {
      assert.equal(await selected.first().evaluate(selectionInset), '-1px')
      assert.deepEqual(await selected.evaluateAll(cells => cells.map(el => {
        const style = getComputedStyle(el, '::before')
        return [style.borderWidth, style.borderColor]
      })), expectedEdges.map(width => [width, 'rgb(20, 174, 226)']))
      assert.deepEqual(await selected.evaluateAll(cells => cells.map(el => getComputedStyle(el).backgroundColor)),
        ['rgb(16, 66, 92)', 'rgb(16, 66, 92)'])
    }
    await checkSelectionColor(['1px 0px 1px 1px', '1px 1px 1px 0px'])
    assert.equal(await page.locator('.cm-selectionLayer').evaluate(layer => getComputedStyle(layer).visibility), 'hidden')
    assert.deepEqual(await selected.evaluateAll(nodes => nodes.map(n => n.textContent.trim())), ['Value edited', 'Value'])
    await cell.nth(0).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Select column' }).click()
    assert.deepEqual(await selected.evaluateAll(nodes => nodes.map(n => n.textContent.trim())), ['Column', 'Value edited'])
    await checkSelectionColor(['1px 1px 0px', '0px 1px 1px'])
    await page.getByRole('menu').waitFor({ state: 'hidden' })
    await page.keyboard.press('Delete')
    await gridCheck(edited.replace('Column', '').replace('Value edited', ''))
    await addColumn.click()
    assert.equal(await cell.count(), 6)
    await page.keyboard.type('Status')
    await addRow.click()
    await page.keyboard.type('Last')
    await page.keyboard.press('Tab')
    await page.keyboard.type('Done')
    await gridCheck('|  | Column | Status |\n| --- | --- | --- |\n|  | Value |  |\n| Last | Done |  |')
    await page.evaluate(() => window.grid.sourceMode())
    assert.match(await page.locator('.cm-content').innerText(), /\| Last \| Done/)
    await page.evaluate(() => window.grid.close())

    await page.evaluate(() => {
      window.grid = window.documentFixture('Notes\n')
      window.grid.focus()
    })
    await page.keyboard.type('/table')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Name')
    await page.keyboard.press('Tab')
    await page.keyboard.type('Owner')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Sam')
    await gridCheck('Notes\n\n| Name | Owner |\n| --- | --- |\n|  | Sam |')
    await page.evaluate(() => window.grid.close())

    for (const [modifier, key] of [['Meta', 'Backspace'], ['Control', 'Delete']]) {
      const source = '| A | B | C |\n| --- | --- | --- |\n| d | e | f |'
      await page.evaluate(value => { window.grid = window.documentFixture(value, 'bubble') }, source)
      await cell.nth(1).click()
      await cell.nth(5).click({ modifiers: [modifier, 'Shift'] })
      assert.equal(await selected.count(), 4)
      await cell.nth(2).click({ modifiers: [modifier, 'Shift'] })
      assert.equal(await selected.count(), 2)
      await page.keyboard.press(key)
      await gridCheck('| A |  |  |\n| --- | --- | --- |\n| d | e | f |')
      assert.equal(await cell.count(), 6)
      await cell.nth(2).click()
      await cell.nth(1).click({ modifiers: [modifier, 'Shift'] })
      assert.equal(await selected.count(), 2)
      await page.keyboard.press(key)
      await gridCheck('| A |  |  |\n| --- | --- | --- |\n| d | e | f |')
      await page.evaluate(() => window.grid.close())
    }

    await page.evaluate(value => { window.grid = window.documentFixture(value) }, grid)
    await cell.last().click()
    const transfer = async (type, text) => page.evaluate(({ type, text }) => {
      const clipboardData = new DataTransfer()
      if (text !== undefined) {
        clipboardData.setData('text/plain', text)
        clipboardData.setData('text/html', '<table></table>')
      }
      const event = new ClipboardEvent(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', { value: clipboardData })
      if (document.activeElement.dispatchEvent(event)) throw Error(type + ' unhandled')
      return clipboardData.getData('text/plain')
    }, { type, text })
    await transfer('paste', 'A\tB\r\nC\t"D\nE"\r\n')
    await gridCheck('| Column | Column |  |\n| --- | --- | --- |\n| Value | A | B |\n|  | C | D<br>E |')
    assert.equal(await cell.count(), 9)
    await cell.nth(4).click()
    await cell.nth(8).click({ modifiers: ['Shift'] })
    const copiedGrid = await transfer('copy')
    assert.equal(copiedGrid, 'A\tB\nC\t"D\nE"')
    await page.evaluate(() => window.grid.undo())
    await gridCheck(grid)
    await cell.first().click()
    await transfer('paste', copiedGrid)
    await gridCheck('| A | B |\n| --- | --- |\n| C | D<br>E |')
    await page.evaluate(() => window.grid.undo())
    await gridCheck(grid)
    await page.evaluate(() => window.grid.close())

    const keyboardGrid = 'A | B\n--- | ---\nx | y'
    await page.evaluate(value => { window.grid = window.documentFixture(value, 'bubble') }, keyboardGrid)
    await cell.nth(2).click()
    await page.keyboard.press('End')
    await page.keyboard.press('Shift+ArrowRight')
    assert.equal(await selected.count(), 2)
    await page.keyboard.press('Shift+ArrowUp')
    assert.equal(await selected.count(), 4)
    await page.keyboard.press('Shift+ArrowDown')
    assert.equal(await selected.count(), 2)
    await page.keyboard.press('Delete')
    await gridCheck('A | B\n--- | ---\n|  |  |')
    await page.keyboard.press('Shift+ArrowRight')
    assert.equal(await selected.count(), 2)
    await page.keyboard.press('Escape')
    await page.keyboard.type('word')
    await gridCheck('A | B\n--- | ---\n|  | word |')
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    await gridCheck('A | B\n--- | ---\n|  |  |')
    await cell.first().click()
    await page.keyboard.press('End')
    await page.keyboard.press('Backspace')
    await gridCheck('|  | B\n--- | ---\n|  |  |')
    await page.keyboard.type('Title')
    await page.keyboard.press('Shift+ArrowLeft')
    assert.equal(await selected.count(), 0)
    await page.keyboard.press('Backspace')
    await gridCheck('| Titl | B\n--- | ---\n|  |  |')
    await page.keyboard.press('Shift+Home')
    await page.keyboard.press('Delete')
    await gridCheck('|  | B\n--- | ---\n|  |  |')
    await page.evaluate(() => window.grid.close())

    await page.evaluate(value => { window.grid = window.documentFixture(value) }, grid + '\n')
    await page.locator('.cm-line').last().click()
    await page.keyboard.type('x')
    await gridCheck(grid + '\n\nx')
    assert.equal(await cell.count(), 4)
    await page.evaluate(() => window.grid.undo())
    await gridCheck(grid + '\n')
    await page.evaluate(() => { window.grid.sourceMode() })
    await page.locator('.cm-line').last().click()
    await page.keyboard.type('x')
    assert.deepEqual(await page.evaluate(() => window.grid.read()), [grid + '\nx', grid + '\nx'])
    await page.evaluate(() => window.grid.close())

    const windowsGrid = grid.replaceAll('\n', '\r\n') + '\r\n\r\nAfter'
    await page.evaluate(value => { window.grid = window.documentFixture(value) }, windowsGrid)
    await page.locator('.cm-line').filter({ hasText: 'After' }).click()
    const opacity = button => button.evaluate(el => getComputedStyle(el).opacity)
    assert.equal(await opacity(addRow), '0')
    const cellBox = await cell.last().boundingBox()
    const right = cellBox.x + cellBox.width
    const bottom = cellBox.y + cellBox.height + 1 // row bottom border
    assert.equal(Math.round((await addColumn.boundingBox()).x - right), 6)
    assert.equal(Math.round((await addRow.boundingBox()).y - bottom), 6)
    for (const [button, x, y] of [[addColumn, right + 3, bottom - 12], [addRow, right - 12, bottom + 3]]) {
      await cell.last().hover()
      await page.mouse.move(x, y)
      assert.equal(await opacity(button), '1')
      await button.hover()
      assert.equal(await opacity(button), '1')
    }
    await cell.nth(3).click()
    await page.keyboard.press('Enter')
    await page.keyboard.type('New')
    await gridCheck(windowsGrid.replace('\r\n\r\nAfter', '\r\n|  | New |\r\n\r\nAfter'))
    await page.evaluate(() => window.grid.close())

    const rows = Array.from({ length: 500 }, (_, i) => '| Row ' + (i + 1) + ' | Value |')
    const table = ['| Label | Value |', '| --- | ---: |', ...rows, '', 'End'].join('\n')
    await page.evaluate(value => {
      window.table = window.documentFixture(value)
      window.table.focus()
    }, table)
    await page.locator('.md-table-row').last().waitFor()
    assert.ok(await page.locator('.md-table-row').count() < rows.length)
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    assert.equal(await page.evaluate(() => window.table.line()), 502)
    assert.ok(await page.locator('.md-table-row').count() > 0)
    for (let n = 0; n < 4; n++) await page.keyboard.press('PageUp')
    const middle = await page.evaluate(() => window.table.line())
    assert.ok(middle < 490 && middle > 2, String(middle))
    // The horizontal landing position after Page Up depends on the font metrics.
    const column = await page.evaluate(() => window.table.column())
    await page.keyboard.press('Home')
    await page.keyboard.insertText('changed ')
    const changedRow = rows[middle - 3]
    const expected = table.replace(changedRow, changedRow.replace(column ? 'Value' : 'Row', 'changed $&'))
    assert.deepEqual(await page.evaluate(() => window.table.read()), [expected, expected])
    await page.evaluate(() => window.table.close())
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

await checkEditor()
