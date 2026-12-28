import assert from 'node:assert/strict'
import { checkDeployment } from './deployment-browser.mjs'

await checkDeployment({
  landing: '/?via=test',
  async setup(page) {
    assert.equal(await page.getByRole('checkbox').count(), 0)
  },
  async verify({ page, button, ws }) {
    const dialog = page.getByRole('dialog')
    assert.equal(await dialog.count(), 0)
    assert.equal((await page.request.get('/api/navigation/workspace-info')).status(), 404)
    await button('New note').click()
    const editor = page.locator('.cm-content[contenteditable=true]')
    await editor.click()
    await page.keyboard.insertText('[[#Next steps|Jump]]\n\n- [ ] Publish\n\n' + 'Paragraph\n\n'.repeat(60) + '## Next steps')
    await page.keyboard.press('ControlOrMeta+Home')
    await editor.getByRole('checkbox', { name: 'Publish', exact: true }).focus()
    await page.keyboard.press('ControlOrMeta+Shift+e')
    await button('Editor: Markdown').waitFor()
    assert.ok(await editor.evaluate(element => element === document.activeElement))
    await page.keyboard.press('ControlOrMeta+Shift+e')
    await button('Editor: Visual').waitFor()
    // Reopening the same hash should also scroll the virtualized document.
    for (let visit = 0; visit < 2; visit++) {
      await page.keyboard.press('ControlOrMeta+Home')
      await editor.getByText('Jump', { exact: true }).click({ modifiers: ['ControlOrMeta'] })
      await page.waitForURL(url => decodeURIComponent(url.hash) === '#Next steps')
      await page.waitForFunction(() => {
        const heading = document.querySelector('.cm-preview-heading')?.getBoundingClientRect()
        return heading && heading.top >= 0 && heading.bottom <= innerHeight
      })
    }
    for (const path of ['/', '/?via=invalid', '/?via=test&via=other']) {
      await page.goto(path)
      await button('New note').waitFor()
      assert.equal(await dialog.count(), 0)
    }
    await page.goto('/settings/workspaces/' + ws.id)
    await page.getByText(/Settings for/).waitFor()
    await page.goto('/settings/account')
    await page.getByRole('heading', { name: 'Account', exact: true }).first().waitFor()
  },
})
console.log('Independent core checks passed')
