import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

async function checkConnectionToast(page, type = 'error') {
  const notice = page.locator(`[data-sonner-toast][data-type=${type}]:not([data-removed=true])`)
  const loading = type === 'loading'
  await notice.getByText(loading ? 'Connecting…' : 'Couldn’t connect', { exact: true }).waitFor()
  assert.ok(await notice.evaluate(el => {
    window.connectionToast ??= el
    return el === window.connectionToast
  }), 'Retry must update the same toast')
  assert.ok(await notice.evaluate(el => {
    window.connectionToastHeight ??= el.offsetHeight
    return el.offsetHeight === window.connectionToastHeight
  }), 'Connecting and the retry toast must stay the same height')
  assert.ok(await notice.evaluate(el => {
    const style = getComputedStyle(el)
    const radius = style.getPropertyValue('--radius-2xl')
    return radius && style.getPropertyValue('--border-radius') === radius && parseFloat(style.borderRadius) > 0
  }), 'Use the theme’s 2xl radius for both toast states')
  assert.equal(await page.locator('[data-sonner-toast]').count(), 1)
  assert.equal(await page.locator('main [data-sonner-toaster], main [role=status]').count(), 0)
  assert.equal(await page.locator('main section > div:first-child').evaluate(el => getComputedStyle(el).filter), 'none')
  assert.equal(await notice.getAttribute('data-styled'), 'true')
  assert.equal(await notice.getAttribute('data-dismissible'), 'false')
  if (loading) {
    assert.ok(await notice.locator('[data-icon] .animate-spin').isVisible())
    assert.equal(await notice.locator('button').count(), 0)
  } else {
    const retry = notice.getByRole('button', { name: 'Retry' })
    assert.equal(await notice.getByRole('button').count(), 1)
    assert.ok(await retry.isEnabled())
    assert.equal(await retry.getAttribute('data-variant'), 'destructive')
    assert.equal(await retry.getAttribute('data-size'), 'xs')
    assert.equal(await retry.evaluate(el => el.offsetHeight), 24)
    assert.equal(await page.getByText('Connecting…').count(), 0)
  }
  assert.equal(await page.locator('main [data-slot=empty]').count(), 0)
  await notice.scrollIntoViewIfNeeded()
  const { height, right, bottom, overlaps } = await notice.evaluate(el => {
    const rect = el.getBoundingClientRect()
    return {
      height: rect.height,
      right: innerWidth - rect.right,
      bottom: innerHeight - rect.bottom,
      overlaps: [...document.querySelectorAll('main :is(button, input, a)')].some(control => {
        const box = control.getBoundingClientRect()
        return rect.left < box.right && rect.right > box.left && rect.top < box.bottom && rect.bottom > box.top
      }),
    }
  })
  const narrow = page.viewportSize().width < 800
  assert.ok(height <= 42 && right > 0 && right <= 32, 'Expected a compact right-aligned toast')
  assert.ok(narrow ? bottom === 56 : bottom > 0 && bottom <= 32, 'Keep the toast above the server button in narrow windows')
  assert.ok(!overlaps, 'The toast must leave the form and server picker accessible')
}

async function checkSignInFooter(page) {
  const button = page.locator('[data-desktop-sign-in] > footer button')
  const { width, height } = page.viewportSize()
  const box = await button.boundingBox()
  assert.ok(Math.abs(box.x + box.width / 2 - width / 2) < 1)
  assert.equal(height - box.y - box.height, 16)
  assert.ok(await button.evaluate(el => {
    const icon = el.querySelector('svg')
    const label = el.querySelector('span')
    const gap = parseFloat(getComputedStyle(el).columnGap)
    const content = icon.getBoundingClientRect().width + gap + label.getBoundingClientRect().width
    return el.clientWidth - content <= 21
  }), 'The server button should fit its label')
  const notice = page.locator('[data-sign-in-form] > p')
  assert.equal(await notice.textContent(),
    'By continuing, you agree to our Terms of Service and Privacy Policy.')
  assert.equal((await notice.boundingBox()).height, 32)
}

async function checkDialogFooter(dialog) {
  const style = await dialog.locator('[data-slot$="dialog-footer"]').evaluate(footer => {
    const s = getComputedStyle(footer)
    return [s.borderTopWidth, s.padding, s.marginLeft, s.marginBottom, s.backgroundColor]
  })
  assert.deepEqual(style, ['0px', '0px', '0px', '0px', 'rgba(0, 0, 0, 0)'])
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth))
}

// Render the packaged form and the real signed-out route at the same viewport.
export async function verifyDesktopStartup(browser, origin, bundle) {
  const page = await browser.newPage({ baseURL: origin, serviceWorkers: 'block', colorScheme: 'dark' })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.clock.install()
  const button = name => page.getByRole('button', { name, exact: true })
  const server = page.getByRole('button', { name: /^Manage servers/ })
  const bounds = () => page.evaluate(async () => {
    await document.fonts.ready
    const boxes = [...document.querySelectorAll('[data-sign-in-form] > :is(img,button,hr,p), main section > div:first-child :is(input,button), footer button')]
    return boxes.map(element => {
      const { x, y, width, height } = element.getBoundingClientRect()
      // The label determines button width. Only its center and height should stay fixed.
      if (element.closest('footer')) return [Math.round(x + width / 2), y, height]
      return [x, y, width, height]
    })
  })
  const enabled = () => page.locator('[data-sign-in-form] > button, main section > div:first-child button, footer button')
    .evaluateAll(list => list.map(button => !button.disabled))
  await page.route('**/test-editor/*', route => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1)
    assert.match(name, /^(?:hosts\.css|index\.html|[\w.-]+\.m?js)$/)
    return route.fulfill({ path: join(bundle, name) })
  })
  const bridge = (await readFile(new URL('../../apps/desktop/tauri/src/bridge.js', import.meta.url), 'utf8'))
    .replace('__CLASSY_ORIGIN__', JSON.stringify(origin))
    .replace('__CLASSY_TICKET__', '"test"')
    .replace('__CLASSY_LOGIN_THEME__', 'null')
    .replace('__CLASSY_NATIVE_ABOUT__', 'true')
  await page.addInitScript({ content: `if (location.pathname === '/login') { ${bridge} }` })
  await page.addInitScript(() => {
    // Hold the native reply until the test has measured the first render.
    const nativeReady = new Promise(resolve => { window.releaseNative = resolve })
    if (!location.pathname.startsWith('/test-editor/')) {
      window.__TAURI__ = { core: { async invoke(channel, { input }) {
        if (input.action === 'serverName') { await nativeReady; return 'Office' }
        if (input.action === 'server') window.usedPicker = true
        if (input.action === 'ready') window.revealed = document.querySelector('footer button')?.textContent ?? ''
      } } }
      return
    }
    const cloud = 'https://app.classy.md'
    const data = { selected: cloud, cloud, list: [cloud], names: {} }
    let state = { screen: 'loading', attempt: 1, host: cloud, dark: matchMedia('(prefers-color-scheme: dark)').matches }
    window.notify = patch => {
      state = { ...state, ...patch }
      window.dispatchEvent(new CustomEvent('classy-controls', { detail: state }))
    }
    window.__TAURI__ = { core: {
      async invoke(channel, { action, input }) {
        if (channel === 'controls') {
          if (action === 'local') window.usedLocal = true
          else if (action === 'server') window.notify({ overlay: 'server' })
          else if (action === 'close') window.notify({ overlay: null })
          else if (action === 'retry') window.notify({ incompatible: false, attempt: state.attempt + 1 })
          else if (action === 'start') { await nativeReady; window.notify({}) }
          else throw Error('Unexpected startup action ' + action)
          return
        }
        if (channel === 'hosts') {
          if (input.action === 'save') {
            data.list.push(input.url)
            data.names[input.url] = input.name
          }
          if (input.action === 'rename') data.names[input.url] = input.name
          if (input.action === 'use') {
            data.selected = input.url
            window.notify({ host: input.url, attempt: state.attempt + 1, overlay: null, incompatible: false })
          }
          return structuredClone(data)
        }
        throw Error('Unexpected startup channel ' + channel)
      },
    } }
  })

  let failure = false
  await page.route('**/api/navigation/start', route => failure
    ? route.fulfill({ status: 503, json: { error: 'Private server failure' } })
    : route.fulfill({ json: {
        methods: { email: false, google: true, github: false, footer: 'By signing in, you agree to the terms of service and privacy policy.' },
      } }))
  try {
    for (const [width, height, colorScheme] of [[1180, 760, 'dark'], [390, 400, 'light']]) {
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme })
      await page.goto('/test-editor/index.html')
      await checkConnectionToast(page, 'loading')
      const pending = await bounds()
      await page.evaluate(() => window.releaseNative())
      await server.getByText('Classy Cloud (app.classy.md)', { exact: true }).waitFor()
      await checkSignInFooter(page)
      assert.deepEqual(await bounds(), pending)
      const [logo, local, line, email, submit, google, github, notice, picker] = pending
      assert.equal(pending.length, 9)
      assert.equal(logo[2], height === 400 ? 24 : 48)
      assert.equal(local[2], 280)
      assert.ok(local[1] + local[3] < line[1] && line[1] + line[3] < email[1])
      assert.equal(line[3], 1)
      assert.deepEqual([submit[1] - email[1] - email[3], google[1] - submit[1] - submit[3], github[1] - google[1] - google[3]], [12, 12, 12])
      assert.ok(github[1] + github[3] < notice[1] && notice[1] + notice[3] < picker[1])
      assert.equal(picker[1] + picker[2], height - 16)
      assert.equal(await page.locator('main h1:visible').count(), 0)
      assert.deepEqual(await page.locator('[data-sign-in-form] p a').evaluateAll(links => links.map(link => link.href)),
        ['https://classy.md/terms', 'https://classy.md/privacy'])
      assert.deepEqual(await server.evaluate(button => {
        const icon = button.querySelector('svg[data-symbol=cloud-server]')
        const legal = getComputedStyle(document.querySelector('[data-sign-in-form] > p'))
        const text = getComputedStyle(button)
        return [text.fontSize, text.fontSize === legal.fontSize && text.lineHeight === legal.lineHeight,
          icon.getBoundingClientRect().width,
          [icon, button, button.querySelector('span')].every(el => getComputedStyle(el).color === legal.color)]
      }), ['12px', true, 14, true])
      assert.match(await page.locator('main img').getAttribute('src'), /^data:/)
      assert.deepEqual(await enabled(), [true, false, false, false, true])
      await server.click()
      await page.getByRole('radio', { name: 'Classy Cloud app.classy.md' }).waitFor()
      await checkDialogFooter(page.getByRole('dialog'))
      await page.evaluate(() => window.notify({ incompatible: true }))
      await button('Done').click()
      await checkConnectionToast(page)
      assert.deepEqual(await bounds(), pending)
      assert.equal(await page.getByRole('textbox').count(), 0)
      for (let attempt = 0; attempt < 2; attempt++) {
        await button('Retry').click()
        await checkConnectionToast(page, 'loading')
        assert.deepEqual(await bounds(), pending)
        await page.clock.fastForward(8200)
        await checkConnectionToast(page)
        assert.deepEqual(await bounds(), pending)
      }
      await button('Retry').click()
      await checkConnectionToast(page, 'loading')
      await page.evaluate(() => window.dispatchEvent(new Event('offline')))
      await checkConnectionToast(page)
      await page.clock.fastForward(15000)
      await checkConnectionToast(page)
      assert.deepEqual(await bounds(), pending)
      await button('Open local files').click()
      assert.equal(await page.evaluate(() => window.usedLocal), true)
      await server.click()
      await button('Add server').click()
      await page.getByLabel('Server address').fill(origin)
      const name = page.getByLabel('Name (optional)')
      await name.fill(' Classy Cloud ')
      assert.ok(await button('Save').isDisabled())
      assert.equal(await name.getAttribute('aria-invalid'), 'true')
      await name.fill('  Studio  ')
      await button('Save').click()
      const host = new URL(origin).host
      await page.getByRole('radio', { name: 'Studio ' + host, exact: true }).waitFor()
      await button('Remove Studio ' + host).click()
      const removal = page.getByRole('alertdialog', { name: 'Remove server?' })
      await checkDialogFooter(removal)
      await removal.getByRole('button', { name: 'Cancel' }).click()
      await button('Rename Studio ' + host).click()
      assert.ok(await page.getByLabel('Server address').getAttribute('readonly') !== null)
      assert.equal(await name.inputValue(), 'Studio')
      await name.fill('')
      await button('Save').click()
      await page.getByRole('radio', { name: host, exact: true }).waitFor()
      await button('Rename ' + host).click()
      await name.fill('Office')
      await button('Save').click()
      await button('Switch server').click()
      await server.getByText('Office (' + host + ')', { exact: true }).waitFor()
      await checkConnectionToast(page, 'loading')
      await checkSignInFooter(page)
      assert.ok((await page.locator('footer').innerText()).includes(host))
      assert.deepEqual(await enabled(), [true, false, false, false, true])

      // The OS can be offline while the selected loopback server remains reachable.
      await page.evaluate(() => window.dispatchEvent(new Event('offline')))
      const switched = await bounds()
      assert.equal(await page.getByRole('alert').count(), 0)
      await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)))
      await page.goto('/login')
      await server.waitFor()
      await page.clock.runFor(100)
      assert.equal(await page.evaluate(() => window.revealed), undefined)
      assert.deepEqual(await bounds(), switched)
      await page.evaluate(() => window.releaseNative())
      await page.clock.resume()
      await server.getByText('Office (' + host + ')', { exact: true }).waitFor()
      await page.waitForFunction(() => window.revealed !== undefined)
      assert.equal(await page.evaluate(() => window.revealed), 'Office (' + host + ')')
      assert.match(await page.locator('main img').getAttribute('src'), /^data:/)
      await button('Sign in with Google').waitFor()
      await checkSignInFooter(page)
      assert.deepEqual(await enabled(), [true, false, true, false, true])
      assert.deepEqual(switched, pending)
      assert.deepEqual(await bounds(), switched)
      assert.equal(await page.getByRole('textbox').isEnabled(), false)
      assert.equal(await page.getByText(/^By signing in,/).count(), 0)
      assert.ok(await page.getByRole('link', { name: 'Terms of Service' }).isVisible())
    }

    failure = true
    await page.reload()
    await checkConnectionToast(page)
    // A missing native reply must leave a usable server address, even on failure.
    await page.waitForFunction(() => window.revealed !== undefined)
    assert.equal(await page.evaluate(() => window.revealed), new URL(origin).host)
    await page.evaluate(() => window.releaseNative())
    await server.getByText('Office (' + new URL(origin).host + ')', { exact: true }).waitFor()
    assert.ok(!(await page.locator('body').innerText()).includes('Private server failure'))
    await server.click()
    assert.ok(await page.evaluate(() => window.usedPicker))
    failure = false
    await button('Retry').click()
    await button('Sign in with Google').waitFor()
    await page.evaluate(() => window.releaseNative())
    assert.deepEqual(await enabled(), [true, false, true, false, true])
    assert.deepEqual(errors, [])
    console.log('Verified packaged sign-in, layout stability, multiple retries, server names and provider availability')
  } finally {
    await page.close()
  }
}

// Drive loads its local page at the selected origin. A redirected session is not an anonymous session.
export async function verifyDriveStartup(browser, origin, bundle) {
  const page = await browser.newPage({ baseURL: origin, serviceWorkers: 'block', viewport: { width: 390, height: 500 } })
  page.setDefaultTimeout(6000)
  try {
    const html = await readFile(join(bundle, 'login.html'), 'utf8')
    const button = name => page.getByRole('button', { name, exact: true })
    const input = page.locator('input[type=email]')
    const position = () => input.evaluate(async field => {
      await document.fonts.ready
      return field.getBoundingClientRect().toJSON()
    })
    await page.addInitScript(() => {
      window.opened = []
      window.lookups = 0
      window.serverName = 'Studio'
      window.webkit = { messageHandlers: { hosts: { postMessage: async input => {
        if (input.action === 'openFooterLink') window.opened.push(input.url)
        if (input.action === 'list') window.lookups++
        return {
          selected: location.origin, cloud: 'https://app.classy.md', names: { [location.origin]: window.serverName },
          list: [location.origin, 'https://app.classy.md', ...Array.from({ length: 8 }, (_, i) => 'https://server-' + i + '.test')],
        }
      } } } }
    })
    await page.route('**/login', route => route.fulfill({ contentType: 'text/html', body: html }))
    await page.route('**/api/navigation/session', route => route.fulfill({ body: 'null', contentType: 'application/json' }))
    await page.route('**/api/navigation/session', route => route.fulfill({ status: 307, headers: { location: '/login' } }), { times: 1 })
    await page.route('**/api/navigation/auth-methods', route => route.fulfill({ json: { email: true, google: false, github: false } }))
    const retry = Promise.withResolvers()
    await page.route('**/api/navigation/auth-methods', async route => {
      await retry.promise
      await route.fulfill({ status: 503, body: 'Private server failure' })
    }, { times: 1 })
    await page.goto('/login')
    await checkConnectionToast(page)
    const server = page.getByRole('button', { name: /^Manage servers, Studio/ })
    await server.waitFor()
    await checkSignInFooter(page)
    const initial = await position()
    await page.getByRole('link', { name: 'Privacy Policy' }).click()
    assert.deepEqual(await page.evaluate(() => window.opened), ['https://classy.md/privacy'])
    assert.ok(await input.isDisabled())
    assert.equal(await button('Open local files').count(), 0)
    await button('Retry').click()
    await checkConnectionToast(page, 'loading')
    retry.resolve()
    await checkConnectionToast(page)
    assert.equal(await page.getByText('Private server failure').count(), 0)
    assert.deepEqual(await position(), initial)
    assert.equal(await page.evaluate(() => window.lookups), 1)
    await page.setViewportSize({ width: 390, height: 400 })
    const short = await server.boundingBox()
    await page.evaluate(() => {
      window.serverName = 'Studio for design, engineering, research and publishing'
      window.dispatchEvent(new Event('classy-server'))
    })
    await server.getByText(/^Studio for design/).first().waitFor()
    assert.equal(await page.evaluate(() => window.lookups), 2)
    assert.ok((await server.boundingBox()).width > short.width)
    assert.ok(await server.evaluate(button => {
      const name = button.querySelector('bdi')
      const host = [...button.querySelectorAll('span')].find(span => span.textContent === location.host)
      return name.scrollWidth > name.clientWidth && host.scrollWidth === host.clientWidth
    }), 'Truncate long names before the address')
    await checkSignInFooter(page)
    await checkConnectionToast(page)
    await server.click()
    const done = button('Done')
    await done.scrollIntoViewIfNeeded()
    assert.ok(await done.evaluate(button => {
      // A modal disables outside pointer events even if a toast paints over its controls.
      const toast = document.querySelector('[data-sonner-toast]')
      const box = button.getBoundingClientRect()
      toast.style.pointerEvents = 'auto'
      const hit = document.elementFromPoint(box.right - 8, box.bottom - 8)
      toast.style.removeProperty('pointer-events')
      return button.contains(hit)
    }), 'The server dialog should appear above the connection toast')
    await done.click()
    await page.setViewportSize({ width: 390, height: 500 })
    await checkConnectionToast(page)
    await button('Retry').click()
    await button('Continue with email').waitFor()
    assert.ok(await input.isEnabled())
    await page.locator('[data-sonner-toast]').waitFor({ state: 'detached' })
    await server.waitFor()
    await checkSignInFooter(page)
    assert.equal(await page.evaluate(() => window.lookups), 3)
    assert.ok(await button('Sign in with Google').isDisabled())
    assert.deepEqual(await position(), initial)
    await page.getByRole('link', { name: 'Terms of Service' }).click()
    assert.deepEqual(await page.evaluate(() => window.opened), ['https://classy.md/privacy', 'https://classy.md/terms'])
    console.log('Verified bundled Drive sign-in, redirect handling and recovery')
  } finally {
    await page.close()
  }
}
