import assert from 'node:assert/strict'

export async function checkDesktopSignIn(browser, origin) {
  // The editor webview and the default browser have separate session cookies.
  const editor = await browser.newPage({ baseURL: origin, serviceWorkers: 'block' })
  const tab = await browser.newPage({ baseURL: origin, serviceWorkers: 'block' })
  editor.setDefaultTimeout(9000)
  tab.setDefaultTimeout(9000)
  await tab.clock.install()
  await editor.addInitScript(() => {
    window.classyDesktopSignIn = {
      postMessage: ({ challenge }) => new Promise(resolve => {
        window.challenge = challenge
        window.finish = resolve
      }),
    }
  })
  await tab.addInitScript(() => {
    window.launches = []
    document.addEventListener('click', event => {
      const href = event.target.closest('a')?.href
      if (!href?.startsWith('app.classy.')) return
      event.preventDefault()
      window.launches.push({ href, page: location.href })
    }, true)
  })
  await editor.goto('/login')
  await editor.getByRole('button', { name: 'Sign in with Google' }).click()
  await editor.getByText('Waiting for browser…').waitFor()
  const challenge = await editor.evaluate(() => window.challenge)

  // Simulate the account chooser. Both requests go to the disposable Classy server.
  const start = await tab.request.get('/api/desktop/sign-in/google?client=editor&challenge=' + challenge, { maxRedirects: 0 })
  const state = new URL(start.headers().location).searchParams.get('state')
  const callback = await tab.request.get('/api/auth/callback/google?code=local&state=' + encodeURIComponent(state), { maxRedirects: 0 })
  const landing = new URL(callback.headers().location, origin)
  assert.equal(landing.origin, origin)
  await tab.goto(landing.href)
  await tab.getByRole('heading', { name: 'You’re signed in' }).waitFor()
  await tab.waitForFunction(() => window.launches.length > 0)
  const launches = () => tab.evaluate(() => window.launches)
  const code = landing.hash.split('/').at(-1)
  const editorLink = {
    href: 'app.classy.editor://sign-in?challenge=' + challenge + '&code=' + code,
    page: origin + '/auth/desktop',
  }
  assert.deepEqual(await launches(), [editorLink])
  await tab.getByRole('link', { name: 'Open Classy Editor' }).click()
  assert.deepEqual(await launches(), [editorLink, editorLink])
  await editor.evaluate(value => window.finish(value), code)
  await editor.getByText('Confirm your details', { exact: true }).waitFor()
  assert.equal((await (await editor.request.get('/api/navigation/session')).json()).user.email, 'google@classy.test')

  await tab.clock.fastForward(61_000)
  await tab.getByRole('link', { name: 'Open Classy Editor' }).waitFor({ state: 'detached' })
  assert.equal(await tab.getByRole('heading', { name: 'You’re signed in' }).count(), 1)
  await tab.reload()
  await tab.getByRole('heading', { name: 'Return to Classy' }).waitFor()
  assert.deepEqual(await launches(), [])
  assert.equal(await tab.getByRole('link').count(), 0)
  await tab.goto('about:blank')
  await tab.goto('/auth/desktop#drive/' + challenge + '/failed')
  await tab.getByRole('heading', { name: 'Couldn’t sign in' }).waitFor()
  await tab.waitForFunction(() => window.launches.length > 0)
  assert.deepEqual(await launches(), [{
    href: 'app.classy.drive://sign-in?challenge=' + challenge + '&error=failed',
    page: origin + '/auth/desktop',
  }])
  await tab.goto('about:blank')
  await tab.goto('/auth/desktop#other/' + challenge + '/' + code)
  await tab.getByRole('heading', { name: 'Return to Classy' }).waitFor()
  assert.equal(await tab.getByRole('link').count(), 0)
  assert.deepEqual(await launches(), [])
  console.log('Desktop browser return, manual reopen, sign-in, reload and denial passed')
}
