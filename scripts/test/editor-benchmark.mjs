import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { firefox, webkit } from 'playwright-core'
import { buildEditorFixture } from './editor-fixture.mjs'

// No network, server or disk persistence in the timed section. Exercise the
// same Visual editor and Y.Text binding as the interactive regression suite.
const table = ['| Step | Owner |', '| --- | --- |', '| Review | Kim |', '| Done | Sam |']
const prose = ['Text goes here.', '', 'A sentence with some text.', '', 'A second section.', '', 'Body copy.', '### Header', '', '']
const grid = ['Text goes here.', '', ...table, '', '### Header', '', '']
const mixed = [
  'Text goes here.', '', '## Project', '', '- [x] Review **large** files', '- Follow the [guide](https://example.org/)',
  '', 'A paragraph with emphasis and inline code.', '', '~~~ts', 'let n = 2', '~~~', '',
  'An [external link](https://example.org/next)', '', ...table, '',
]
const repeat = (lines, count) => (lines.join('\n') + '\n').repeat(count)
const annotated = [
  'Text goes here.', '', '> [!NOTE]', '> Text with &amp; and [a link][site].', '',
  'See the note[^n].', '', '[site]: /path', '', '[^n]: Explanation.', '',
]
const notes = {
  ordinary: repeat(mixed, 8),
  prose: repeat(prose, 500),
  grid: repeat(grid, 500),
  large: [...grid.slice(0, 4), ...Array.from({ length: 500 }, (_, i) => '| Review | Kim' + i + ' |'), '', 'After'].join('\n'),
  mixed: repeat(mixed, 250),
  annotated: Array.from({ length: 250 }, (_, i) => repeat(annotated, 1)
    .replaceAll('[site]', '[site' + i + ']').replaceAll('[^n]', '[^n' + i + ']')).join(''),
  markdown: repeat(grid, 500),
}

function stats(values) {
  values.sort((a, b) => a - b)
  const mid = values.length / 2
  return {
    median: (values[mid - 1] + values[mid]) / 2,
    p95: values[Math.ceil(0.95 * values.length) - 1],
    mean: Number((values.reduce((sum, ms) => sum + ms) / values.length).toFixed(3)),
  }
}

async function measure({ doc, task, markdown, offset }) {
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
  const editor = window.documentFixture(doc, 'bubble')
  try {
    if (markdown) editor.sourceMode()
    editor.focus(offset)
    const { view } = editor
    const dispatch = [], frames = []
    const insert = task === 'typing' || task === 'cell'
    const revision = task === 'punctuation' ? '.' : task === 'split' ? '\n' : ''
    for (let i = 0; i < 37; i++) {
      if (!editor.parse()) throw new Error('Unfinished parse')
      await frame()
      const head = editor.head()
      const start = performance.now()
      if (insert) {
        view.dispatch({ changes: { from: head, insert: 'x' }, selection: { anchor: head + 1 }, userEvent: 'input.type' })
      } else if (revision) {
        const value = i % 2 ? '' : revision
        view.dispatch({
          changes: { from: offset, to: head, insert: value }, selection: { anchor: offset + value.length },
          userEvent: value ? 'input.type' : 'delete.backward',
        })
      } else if (task === 'arrow') {
        view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', {
          key: i % 2 ? 'ArrowDown' : 'ArrowUp', bubbles: true, cancelable: true,
        }))
      } else {
        const next = offset + 1 + i % 7
        view.dispatch({ selection: { anchor: task === 'selection' ? offset : next, head: next }, userEvent: 'select' })
      }
      const elapsed = performance.now() - start
      await frame()
      const nextFrame = performance.now() - start
      if (i >= 5) {
        dispatch.push(elapsed)
        frames.push(nextFrame)
      }
      if (task === 'arrow' && editor.head() === head) throw new Error('Arrow did not move')
    }
    const expected = doc.slice(0, offset) + (insert ? 'x'.repeat(37) : revision) + doc.slice(offset)
    if (!editor.read().every(value => value === expected)) throw new Error('Unexpected editor or Yjs text')
    return { dispatch, frames }
  } finally {
    editor.close()
  }
}

async function benchmarkEditor() {
  const { script, styles } = await buildEditorFixture()
  const font = await readFile('node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2')
  for (const engine of [firefox, webkit]) {
    const browser = await engine.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 900, height: 700 } })
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
      await page.route('**/*', route => route.fulfill(route.request().url().endsWith('.woff2')
        ? { contentType: 'font/woff2', body: font }
        : { contentType: 'text/html', body: '<!doctype html><body></body>' }))
      await page.goto('http://classy.test/')
      await page.addStyleTag({ content: styles })
      await page.addScriptTag({ content: script })
      for (const [kind, doc] of Object.entries(notes)) {
        const markdown = kind === 'markdown'
        const tasks = ['typing', 'move', 'selection']
        if (kind === 'grid' || kind === 'ordinary' || kind === 'mixed') tasks.push('punctuation', 'split')
        if (!markdown && doc.includes('Kim')) tasks.push('cell', 'arrow')
        for (const task of tasks) {
          const offset = task === 'cell' || task === 'arrow' ? doc.indexOf('Kim') + 3 : 2
          const { dispatch, frames } = await page.evaluate(measure, { doc, task, markdown, offset })
          assert.deepEqual(errors, [])
          console.log(JSON.stringify({
            engine: engine.name(), kind, task, n: dispatch.length, dispatch: stats(dispatch), nextFrame: stats(frames),
          }))
        }
      }
    } finally {
      await browser.close()
    }
  }
}

// Record a keydown only once the expected text exists in the editable DOM.
// The following animation frames are opportunities to paint, not a GPU timer.
function recordKeys(editor) {
  window.samples = []
  const line = () => editor.querySelector('.cm-line').textContent
  editor.addEventListener('keydown', event => {
    if (event.key !== 'x') return
    const start = performance.now()
    const previous = line()
    const expected = previous.slice(0, 2) + 'x' + previous.slice(2)
    const observer = new MutationObserver(() => {
      if (line() !== expected) return
      observer.disconnect()
      const dom = performance.now() - start
      requestAnimationFrame(() => {
        const frame = performance.now() - start
        requestAnimationFrame(() => window.samples.push({ dom, frame, secondFrame: performance.now() - start }))
      })
    })
    observer.observe(editor, { characterData: true, childList: true, subtree: true })
  }, { capture: true })
}

async function typeInNote(page, size, engine) {
  const editor = page.locator('.cm-content[contenteditable=true]')
  await editor.locator('.md-table-cell').first().waitFor()
  const close = page.getByRole('button', { name: 'Close details panel', exact: true })
  if (await close.isVisible()) await close.click()
  await editor.evaluate(recordKeys)
  const count = 37
  for (const sidebar of [false, true]) {
    if (sidebar) {
      await page.getByRole('button', { name: 'Open details', exact: true }).click()
      await page.getByRole('button', { name: 'Table of contents', exact: true }).click()
      const details = page.locator('[data-slot="sidebar-container"][data-side="right"]')
      await details.getByText('Header', { exact: true }).first().waitFor()
    }
    await editor.locator('.cm-line').first().click()
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await page.evaluate(() => { window.samples.length = 0 })
    for (let i = 0; i < count; i++) {
      await page.keyboard.press('x')
      await page.waitForFunction(n => window.samples.length === n, i + 1, { timeout: 5000 })
    }
    const samples = await page.evaluate(() => window.samples.slice(5))
    const times = key => stats(samples.map(value => value[key]))
    console.log('Editing', JSON.stringify({
      engine, size, sidebar, n: samples.length, dom: times('dom'), frame: times('frame'), secondFrame: times('secondFrame'),
    }))
  }
  return count * 2
}

export async function benchmarkEditing({ origin, req, owner, workspace, until }) {
  const { signedInPage } = await import('./offline.mjs')
  await req(owner, 'onboarding', { action: 'complete' })
  const { handle } = (await req(owner, 'workspaces')).workspaces[0]
  for (const engine of [firefox, webkit]) {
    const browser = await engine.launch()
    try {
      for (const size of [10, 500]) {
        const text = repeat(grid, size)
        const { id } = await req(owner, 'workspaces/' + workspace + '/notes', {}, 'POST', 201)
        const file = 'sync/files/' + id
        const { rev } = await req(owner, file + '/head')
        await req(owner, file + '/operations', { action: 'edit', op: 'editor-benchmark', base: rev, text })
        const page = await signedInPage(browser, origin, owner, {
          serviceWorkers: 'block', viewport: { width: 1496, height: 900 },
        })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        await page.goto('/' + handle + '/notes/' + id)
        const length = await typeInNote(page, size, engine.name())
        const expected = text.slice(0, 2) + 'x'.repeat(length) + text.slice(2)
        await until(async () => (await req(owner, file + '/head')).text === expected)
        assert.deepEqual(errors, [])
        await page.context().close()
      }
    } finally {
      await browser.close()
    }
  }
}

if (import.meta.main) await benchmarkEditor()
