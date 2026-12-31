// @vitest-environment jsdom
import '../fixtures/editor'
import { toggleInlineMath } from '@/lib/editor/markdown-commands'
import { lineEnd } from '@/lib/editor/line-endings'
import { addProperty, propertyDocument } from '@/lib/editor/properties'
import { EditorView } from '@codemirror/view'
import { Compartment, EditorState } from '@codemirror/state'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, waitFor, screen } from '@testing-library/react'
import { markdownEditor } from '@/features/workspace/editor/setup'
import { livePreview } from '@/lib/editor/live-preview'
import { previewFilesChanged } from '@/lib/editor/property-files'
import { markdownLinkAt } from '@/lib/editor/references'
import { slashCommandsWithTrigger } from '@/lib/editor/slash-commands'

let view: EditorView
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})

function show(doc: string) {
  view = new EditorView({
    doc, parent: document.body, extensions: [markdownEditor, slashCommandsWithTrigger, livePreview()],
  })
  expect(view.state.doc.toString()).toBe(doc)
  return view.contentDOM
}
afterEach(() => { view.destroy(); vi.unstubAllGlobals() })

it('shows the same wikilink alias in a heading as in the outline', () => {
  const dom = show('# [[Folder/| | | --- | --- | Data|Report]]\n\n[[Note|A | B]]')
  expect(dom.querySelector('.cm-preview-h1')?.textContent).toBe('Report')
  expect(dom.querySelectorAll('.cm-wikilink-target')[1]?.textContent).toBe('A | B')
})

it.each(['# ', '## ', '> ', '-   ', '1.  ', '- [ ] ', '> - [x] '])(
  'keeps typing after the visible block marker for %j',
  prefix => {
    const label = 'Markdown'
    const dom = show(prefix + label + '\r\n\r\nNext')
    view.dispatch({ selection: { anchor: 0 }, userEvent: 'select' })
    expect(view.state.selection.main.head).toBe(prefix.length)
    view.dispatch(view.state.replaceSelection('New '), { userEvent: 'input.type' })
    expect(view.state.doc.line(1).text).toBe(prefix + 'New ' + label + '\r')
    expect(dom.querySelector('.cm-line')?.textContent).toContain('New Markdown')
    if (prefix.includes('[')) {
      const checkbox = dom.querySelector<HTMLInputElement>('input[type=checkbox]')
      expect(checkbox?.checked).toBe(prefix.includes('[x]'))
      expect(checkbox?.getAttribute('aria-label')).toBe('New Markdown')
    }
  },
)

it('renders adjacent wiki aliases, ordinary links and emphasis in document order', () => {
  const dom = show('[[One|**First**]][[Two]] [Third](/third) [[Four|*Last*]]')
  expect(dom.textContent).toBe('FirstTwo Third Last')
  expect(Array.from(dom.querySelectorAll('.cm-wikilink-target'), el => el.textContent)).toEqual(['First', 'Two', 'Last'])
})

it('distinguishes rules, underlined headings and literal code across line endings', () => {
  const dom = show('---\r\n\r\nTitle\r\n---\r\n\r\n* * *\r\n\r\n___\r\n\r\n```\r\n---\r\n```')
  expect(dom.querySelectorAll('[role=separator]')).toHaveLength(3)
  expect(dom.querySelector('.cm-preview-h2')?.textContent).toBe('Title')
})

it('inserts a slash divider without changing the preceding paragraph into a heading', async () => {
  const dom = show('Text\n')
  view.dispatch({ selection: { anchor: 5 } })
  dom.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))
  await Promise.resolve()
  const option = Array.from(view.dom.querySelectorAll<HTMLButtonElement>('.cm-slashMenuItem')).find(item => item.textContent === 'Divider')
  expect(option).toBeDefined()
  option!.click()
  expect(view.state.doc.toString()).toBe('Text\n\n---\n')
  expect(dom.querySelector('[role=separator]')).toBeTruthy()
})

it('renders metadata and callouts without interpreting their code examples', async () => {
  const dom = show('---\ntitle: Hello\n---\n\n> [!TIP]\n> Advice\n\n`&amp;` &amp; &#169; <https://example.com>\\\nnext')
  await screen.findByRole('button', { name: 'Properties' })
  expect(dom.querySelector('.cm-property-title')?.textContent).toBe('Properties (1)')
  expect(dom.querySelector<HTMLInputElement>('.cm-property-name')?.value).toBe('title')
  await waitFor(() => expect(dom.querySelector('.cm-callout-title')?.textContent).toBe('Tip'))
  expect(dom.querySelectorAll('.cm-callout-TIP')).toHaveLength(2)
  expect(dom.textContent).toContain('&amp; & © https://example.com')
  expect(dom.textContent).not.toContain('\\')
})

it('resolves full, collapsed and shortcut references and numbered footnotes', () => {
  const dom = show('[Docs][A] [a][] [A] [missing] ![Alt][pic] See[^a].\n\n[a]: https://example.com\n[pic]: img.png\n\n[^a]: Some text.')
  expect(markdownLinkAt(view.state, 2)?.url).toBe('https://example.com')
  expect(dom.querySelectorAll('.cm-preview-link')).toHaveLength(3)
  expect(dom.querySelector('.cm-image-fallback')?.textContent).toContain('"img.png" not found')
  expect(dom.textContent).toContain('[missing]')
  expect(dom.querySelector('.cm-image-embed')?.getAttribute('aria-label')).toContain('Alt')
  const footnote = dom.querySelector<HTMLButtonElement>('.cm-footnote')!
  expect(footnote.textContent).toBe('1')
  footnote.click()
  view.dom.querySelector<HTMLButtonElement>('.cm-footnote-editor button')!.click()
  expect(view.state.selection.main.head).toBe(view.state.doc.toString().lastIndexOf('[^a]'))
  dom.querySelector<HTMLButtonElement>('.cm-footnote-number')!.click()
  expect(view.state.selection.main.head).toBe(view.state.doc.toString().indexOf('[^a]'))
})

it('typesets formulas with accessible MathML while leaving prices, code and active HTML inert', async () => {
  const dom = show('Cost $5 or $10. $x^2$ <kbd>Tab</kbd> `$y$`\n\n$$\n\\frac{1}{2}\n$$\n\n<div onclick="bad()"><strong>Safe</strong></div>\n\n<script>bad()</script>')
  expect(dom.textContent).toContain('Cost $5 or $10.')
  expect(dom.querySelector('kbd')?.textContent).toBe('Tab')
  expect(dom.querySelector('.cm-rendered-HTMLBlock strong')?.textContent).toBe('Safe')
  expect(dom.querySelector('[onclick], script')).toBeNull()
  await waitFor(() => expect(dom.querySelectorAll('.katex-mathml math')).toHaveLength(2))
  expect(dom.querySelectorAll('.katex-html[aria-hidden="true"]')).toHaveLength(2)
  expect(dom.querySelector('.cm-rendered-DisplayMath .katex-display .mfrac')).toBeTruthy()
  expect(dom.querySelector('mfrac')).toBeTruthy()
  view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('x^2') } })
  expect(dom.textContent).not.toContain('$x^2$')
  expect(dom.querySelector('.cm-rendered-InlineMath math')).toBeTruthy()
})

it.each([
  ['InlineMath', '$x^2$', '$y^3$'],
  ['DisplayMath', '$$x^2$$', '$$y^3$$'],
  ['DisplayMath', '$$x^2\n$$', '$$\ny^3\n$$'],
  ['DisplayMath', '  $$  \nx^2\n  $$  ', '  $$  \ny^3\n  $$  '],
  ['DisplayMath', '$$\nx^2\n$$', '$$\ny^3\n$$'],
  ['DisplayMath', '$$\r\nx^2\r\n$$', '$$\r\ny^3\r\n$$'],
])('edits %s in a local popover and preserves the delimiters of %j', async (kind, source, expected) => {
  const doc = 'Before\n\n' + source + '\n\nAfter'
  const dom = show(doc)
  const formula = () => dom.querySelector<HTMLElement>('.cm-rendered-' + kind)!
  formula().click()
  const input = await screen.findByRole('textbox', { name: 'LaTeX' }) as HTMLTextAreaElement | HTMLInputElement
  expect(input.tagName).toBe(kind === 'InlineMath' ? 'INPUT' : 'TEXTAREA')
  const syntax = screen.getByRole('link', { hidden: true })
  expect(syntax.textContent?.trim()).toBe('LaTeX syntax')
  expect(syntax.getAttribute('data-variant')).toBe('ghost')
  expect(syntax.querySelector('[data-icon="inline-end"]')?.getAttribute('data-symbol')).toBe('arrow-up-right-01')
  expect(syntax.getAttribute('href')).toBe('https://katex.org/docs/supported.html')
  expect(syntax.getAttribute('target')).toBe('_blank')
  expect(input.value).toBe('x^2')
  fireEvent.input(input, { target: { value: 'y^3' } })
  await waitFor(() => expect(formula().querySelector('mi')?.textContent).toBe('y'))
  expect(view.state.sliceDoc()).toBe(doc)
  expect(dom.innerHTML).not.toContain('$y^3$')
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(view.state.sliceDoc()).toBe(doc)
  await waitFor(() => expect(input.isConnected).toBe(false))
  await waitFor(() => expect(formula().querySelector('mi')?.textContent).toBe('x'))
  formula().click()
  const next = await screen.findByRole('textbox', { name: 'LaTeX' })
  fireEvent.input(next, { target: { value: 'y^3' } })
  fireEvent.keyDown(next, { key: 'Enter' })
  await waitFor(() => expect(next.isConnected).toBe(false))
  expect(view.state.sliceDoc()).toBe('Before\n\n' + expected + '\n\nAfter')
  const mac = /Mac/.test(navigator.platform)
  fireEvent.keyDown(dom, { key: 'z', metaKey: mac, ctrlKey: !mac })
  expect(view.state.sliceDoc()).toBe(doc)
})

it('keeps the draft on the clicked occurrence across edits and rejects overlapping changes', async () => {
  const dom = show('A $x$ B $x$')
  const edit = async () => {
    dom.querySelectorAll<HTMLElement>('.cm-rendered-InlineMath')[1].click()
    const input = await screen.findByRole('textbox', { name: 'LaTeX' })
    fireEvent.input(input, { target: { value: 'z' } })
    return input
  }
  const input = await edit()
  view.dispatch({ changes: { from: 0, insert: 'Peer ' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(view.state.sliceDoc()).toBe('Peer A $x$ B $z$'))
  const draft = await edit()
  fireEvent.input(draft, { target: { value: 'mine' } })
  const at = view.state.sliceDoc().lastIndexOf('z')
  view.dispatch({ changes: { from: at, to: at + 1, insert: 'theirs' } })
  fireEvent.keyDown(draft, { key: 'Enter' })
  expect(view.state.sliceDoc()).toBe('Peer A $x$ B $theirs$')
  expect((draft as HTMLInputElement).value).toBe('mine')
  // The popover hides outside its anchor's bounds. jsdom has no layout.
  await waitFor(() => expect(screen.getByRole('status', { hidden: true }).textContent).toMatch(/changed/i))
})

it('keeps incomplete LaTeX and extra delimiters local until corrected', async () => {
  const dom = show('Area $x$ here')
  dom.querySelector<HTMLElement>('.cm-rendered-InlineMath')!.click()
  const input = await screen.findByRole('textbox', { name: 'LaTeX' })
  await waitFor(() => expect(dom.querySelector('.cm-math-preview mi')?.textContent).toBe('x'))
  expect(fireEvent.paste(input, { clipboardData: { getData: () => 'x\ny' } })).toBe(false)
  expect(screen.getByRole('status', { hidden: true }).textContent).toMatch(/math block/i)
  expect((input as HTMLInputElement).value).toBe('x')
  expect(view.state.sliceDoc()).toBe('Area $x$ here')
  for (const [value, message] of [
    ['\\frac{1}{', /Invalid LaTeX syntax\..*closing brace/],
    ['x$ and $y', /dollar signs/],
    ['\\unknowncommand{private}', /Unknown command.*\\unknowncommand/],
    ['x^2^3', /^Invalid LaTeX syntax\./],
  ] as const) {
    fireEvent.input(input, { target: { value } })
    expect(input.getAttribute('aria-invalid')).toBe('false')
    expect(input.hasAttribute('aria-describedby')).toBe(false)
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'))
    view.dispatch({ selection: { anchor: 0 } })
    const error = screen.getByRole('status', { hidden: true })
    expect(input.getAttribute('aria-describedby')).toBe(error.id)
    expect(error.textContent).toMatch(message)
    expect(error.textContent).not.toMatch(/KaTeX parse error|private/)
    if (value.startsWith('\\frac')) expect(dom.querySelector('.cm-math-preview mi')?.textContent).toBe('x')
    expect(view.state.sliceDoc()).toBe('Area $x$ here')
  }
  fireEvent.input(input, { target: { value: '\\frac{1}{2}' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(view.state.sliceDoc()).toBe('Area $\\frac{1}{2}$ here'))
})

it('points out a missing backslash at the start of an aligned block and lets the author correct it', async () => {
  const dom = show('$$\nx\n$$')
  dom.querySelector<HTMLElement>('.cm-rendered-DisplayMath')!.click()
  const input = await screen.findByRole('textbox', { name: 'LaTeX' })
  const value = 'begin{aligned}f(x) &= 1 \\\\ y &= 2\\end{aligned}'
  fireEvent.input(input, { target: { value } })
  fireEvent.keyDown(input, { key: 'Enter' })
  const error = await screen.findByRole('status', { hidden: true })
  expect(error.textContent).toContain('\\begin{aligned}')
  expect(view.state.sliceDoc()).toBe('$$\nx\n$$')
  fireEvent.input(input, { target: { value: '\\' + value } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(view.state.sliceDoc()).toBe('$$\n\\' + value + '\n$$'))
})

it('drops the old result if the saved formula becomes invalid', async () => {
  const dom = show('$x$')
  await waitFor(() => expect(dom.querySelector('math')).toBeTruthy())
  view.dispatch({ changes: { from: 1, to: 2, insert: '\\frac{' } })
  await waitFor(() => expect(dom.querySelector('.cm-rendered-InlineMath')?.textContent).toBe('$\\frac{$'))
})

it.each([
  ['$a+b$ next', '$a+b$! next'],
  ['$$\na+b\n$$\n~~~js\nnext\n~~~', '$$\na+b\n$$\n~~~js\n!next\n~~~'],
])('moves the Markdown caret out of a rendered formula on returning to Visual in %j', (doc, expected) => {
  const mode = new Compartment()
  view = new EditorView({ parent: document.body, doc, selection: { anchor: doc.indexOf('+') },
    extensions: [markdownEditor, mode.of([])] })
  view.dispatch({ effects: mode.reconfigure(livePreview()) })
  view.dispatch(view.state.replaceSelection('!'))
  expect(view.state.sliceDoc()).toBe(expected)
})

it('stops formula edits when the note becomes read-only', async () => {
  const lock = new Compartment()
  view = new EditorView({ parent: document.body, doc: '$x$', extensions: [markdownEditor, livePreview(), lock.of([])] })
  const formula = () => view.contentDOM.querySelector<HTMLElement>('.cm-rendered-InlineMath')!
  formula().click()
  const input = await screen.findByRole('textbox', { name: 'LaTeX' })
  fireEvent.input(input, { target: { value: 'unsaved' } })
  view.dispatch({ effects: lock.reconfigure(EditorState.readOnly.of(true)) })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(view.state.sliceDoc()).toBe('$x$')
  fireEvent.keyDown(input, { key: 'Escape' })
  await waitFor(() => expect(input.isConnected).toBe(false))
  formula().click()
  expect(screen.queryByRole('textbox', { name: 'LaTeX' })).toBeNull()
})

it('uses code shading in Markdown, keeps dollar signs visible and clears the styling in Visual', async () => {
  const preview = new Compartment()
  const doc = 'Price $5 and $10. Then $x$ and $$y$$.\n\n$$\r\nz\r\n$$\r\n\r\n' + '\x60$literal$\x60'
  view = new EditorView({ parent: document.body, doc, extensions: [markdownEditor, preview.of([])] })
  const dom = view.contentDOM
  expect(Array.from(dom.querySelectorAll('.cm-math-delimiter'), el => el.textContent)).toEqual(['$', '$', '$$', '$$', '$$', '$$'])
  expect(dom.querySelectorAll('.cm-math-line')).toHaveLength(3)
  expect(dom.querySelectorAll('.cm-math-inline')).toHaveLength(2)
  expect(dom.querySelector('math')).toBeNull()
  view.dispatch({ effects: preview.reconfigure(livePreview()) })
  await waitFor(() => expect(dom.querySelectorAll('math')).toHaveLength(3))
  expect(dom.querySelector('.cm-math-line, .cm-math-inline, .cm-math-delimiter')).toBeNull()
  view.dispatch({ effects: preview.reconfigure([]) })
  expect(dom.querySelectorAll('.cm-math-line')).toHaveLength(3)
  expect(view.state.sliceDoc()).toBe(doc)
})

function press(key: string) {
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

it.each([
  ['[file](file.txt)', 1, '\n[file](file.txt)'],
  ['[file](file.txt)', 5, '[file](file.txt)\n'],
  ['[file](file.txt "title")', 3, '[fi](file.txt "title")\n[le](file.txt "title")'],
  ['[**file**](url)', 5, '[**fi**](url)\n[**le**](url)'],
  ['[[file]]', 4, '[[file|fi]]\n[[file|le]]'],
  ['[file][id]\n\n[id]: url', 3, '[fi][id]\n[le][id]\n\n[id]: url'],
] as const)('keeps links rendered when splitting %s at %i', (doc, anchor, expected) => {
  show(doc)
  view.dispatch({ selection: { anchor } })
  press('Enter')
  expect(view.state.doc.toString()).toBe(expected)
})

it.each([
  ['[file](file.txt)', 4, 16, '[fil](file.txt)'],
  ['[file](file.txt)', 2, 0, '[ile](file.txt)'],
  ['[file](url) tail', 4, 16, '[fil](url)'],
  ['[**file**](url)', 6, 15, '[**fil**](url)'],
  ['**file**', 5, 8, '**fil**'],
  ['[file](url)', 1, 11, ''],
] as const)('deletes visible text across markup in %s from %i to %i', (doc, anchor, head, expected) => {
  show(doc)
  view.dispatch({ selection: { anchor, head } })
  press('Backspace')
  expect(view.state.doc.toString()).toBe(expected)
})

it('selects a divider as a block and removes it without joining paragraphs', () => {
  const dom = show('one\n\n---\ntwo')
  dom.querySelector<HTMLElement>('.cm-divider')!.click()
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('---')
  press('Backspace')
  expect(view.state.doc.toString()).toBe('one\n\ntwo')
})

it('keeps single-word footnotes plain and removes only the last reference’s definition', () => {
  const dom = show('a[^x]b[^x]\n\n[^x]: Plain')
  expect(dom.querySelector('.cm-footnote-definition .tok-url')).toBeNull()
  expect(dom.querySelectorAll('.cm-footnote')).toHaveLength(2)
  view.dispatch({ changes: { from: 1, to: 5 }, userEvent: 'delete' })
  expect(view.state.doc.toString()).toBe('ab[^x]\n\n[^x]: Plain')
  view.dispatch({ changes: { from: 2, to: 6 }, userEvent: 'delete' })
  expect(view.state.doc.toString()).toBe('ab')
})

it.each(['\n', '\r\n'])('removes adjacent orphaned footnotes and their trailing separators (%j)', eol => {
  const markers = 'Body[^1][^2]'
  show([markers, '', '[^1]: One', '', '[^2]: Two'].join(eol))
  view.dispatch({ changes: { from: 4, to: markers.length }, userEvent: 'delete' })
  expect(view.state.doc.toString()).toBe('Body')
})

it('checks definitions and surviving markers beyond the initial Markdown parse', () => {
  const middle = ('A paragraph of body text. '.repeat(12) + '\n\n').repeat(18)
  show('Body[^1][^2]\n\n[^1]: Keep\n\n' + middle + 'End[^1]\n\n[^2]: Remove')
  view.dispatch({ changes: { from: 4, to: 12 }, userEvent: 'delete' })
  expect(view.state.doc.toString()).toBe('Body\n\n[^1]: Keep\n\n' + middle + 'End[^1]')
})

it.each([
  ['Before\r\n\r\n', '```', 'Before\r\n\r\n```\r\n\r\n```'],
  ['| A | B |\r\n| - | - |\r\n| a | b |\r\n', 'T', '| A | B |\r\n| - | - |\r\n| a | b |\r\n\r\nT'],
])('maintains Windows line endings when typing %s %j', (source, input, expected) => {
  show(source)
  view.dispatch({ selection: { anchor: source.length } })
  view.dispatch({ ...view.state.replaceSelection(input), userEvent: 'input.type' })
  expect(view.state.doc.toString()).toBe(expected)
})

it.each(['[Example](https://example.org)', '[[Target|Example]]'])('keeps the destination when deleting outside %s', link => {
  const source = 'See ' + link + ' now'
  show(source)
  view.dispatch({ selection: { anchor: source.indexOf('Example') + 'Example'.length } })
  press('Backspace')
  expect(view.state.doc.toString()).toBe(source.replace('Example', 'Exampl'))
  press('Delete')
  expect(view.state.doc.toString()).toBe(source.replace('Example', 'Exampl').replace(' now', 'now'))
  view.dispatch({ selection: { anchor: source.indexOf('Example') } })
  press('Backspace')
  expect(view.state.doc.toString()).toBe('See' + link.replace('Example', 'Exampl') + 'now')
})

it('changes a callout type without replacing its contents', async () => {
  const dom = show('> [!TIP]\n> Advice')
  await screen.findByRole('button', { name: 'Callout type, Tip' })
  fireEvent.keyDown(dom.querySelector('button')!, {key: 'Enter'})
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Important' }))
  expect(view.state.doc.toString()).toBe('> [!IMPORTANT]\n> Advice')
})

it('edits one YAML value without changing comments, list style or line endings', async () => {
  const source = '---\r\n# keep\r\ntags: [one, two]\r\nready: false # draft\r\n---\r\nBody'
  show(source)
  const checkbox = await screen.findByRole('checkbox', { name: 'ready' })
  expect(checkbox.getAttribute('data-slot')).toBe('checkbox')
  fireEvent.click(checkbox)
  expect(view.state.doc.toString()).toBe(source.replace('false', 'true'))
  await waitFor(() => expect(checkbox.getAttribute('aria-checked')).toBe('true'))
  const mac = /Mac/.test(navigator.platform)
  fireEvent.keyDown(checkbox, { key: 'z', metaKey: mac, ctrlKey: !mac })
  expect(view.state.doc.toString()).toBe(source)
  fireEvent.keyDown(checkbox, { key: mac ? 'z' : 'y', shiftKey: mac, metaKey: mac, ctrlKey: !mac })
  expect(view.state.doc.toString()).toBe(source.replace('false', 'true'))
})

it('edits folded quoted text without changing adjacent YAML or losing its continuation', async () => {
  const description = '"A question with a short\n  answer: yes."'
  const source = '---\ntitle: Example\ndescription: ' + description + ' # keep\nready: true\n---\nBody'
  show(source)
  const input = await screen.findByLabelText('description') as HTMLTextAreaElement
  expect(input.value).toBe('A question with a short answer: yes.')
  fireEvent.blur(input)
  expect(view.state.doc.toString()).toBe(source)
  fireEvent.change(input, { target: { value: 'Updated' } })
  fireEvent.blur(input)
  expect(view.state.doc.toString()).toBe(source.replace(description, 'Updated'))
})

it.each(['"One\\nTwo"', '|-\n  One\n  Two'])('edits multiline text from %s without changing adjacent YAML', async value => {
  const source = '---\ndescription: ' + value + '\nready: true\n---\nBody'
  show(source)
  const field = await screen.findByLabelText('description') as HTMLTextAreaElement
  expect(field.value).toBe('One\nTwo')
  fireEvent.blur(field)
  expect(view.state.doc.toString()).toBe(source)
  fireEvent.change(field, { target: { value: 'One\n\nThree\n' } })
  fireEvent.blur(field)
  expect(view.state.doc.toString()).toBe(source.replace(value, '"One\\n\\nThree\\n"'))
})

it('shows remote images as unavailable without fetching them or styling them as links', () => {
  const dom = show('![Example](https://example.com/photo.jpg)')
  expect(dom.querySelector('.cm-image-fallback')?.textContent).toContain('"https://example.com/photo.jpg" not found')
  expect(dom.querySelector('img[src], .cm-preview-link')).toBeNull()
})

it('keeps both visual selection endpoints after the YAML fence', () => {
  const header = '---\nstatus: Draft\n---\n'
  show(header + '## Assumptions\nBody')
  view.dispatch({ selection: { anchor: view.state.doc.length, head: 0 } })
  expect(view.state.selection.main.head).toBe(header.length)
  view.dispatch({ selection: { anchor: 0 } })
  expect(view.state.selection.main.head).toBe(header.length)
})

it('gives standalone missing images a block and keeps inline references in their paragraph', () => {
  const dom = show('![Missing](missing.png)\n\nBefore ![Inline](inline.png) after')
  expect(dom.querySelectorAll('.cm-image-line')).toHaveLength(1)
  expect(dom.querySelectorAll('.cm-image-embed .cm-image-fallback')).toHaveLength(2)
  const image = dom.querySelector<HTMLElement>('.cm-image-line .cm-image-embed')!
  expect(image.getAttribute('aria-label')).toContain('Missing')
  expect(image.draggable).toBe(true)
  image.click()
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('![Missing](missing.png)')
})

it('shows imported objects and mixed lists as collapsible, read-only YAML', async () => {
  const source = '---\ninfo:\n  key: value\n  ids: [1, 2]\npeople:\n  - name: Grace\ntitle: Draft # keep\n---\nBody'
  show(source)
  const toggle = await screen.findByRole('button', { name: 'YAML for info' })
  const row = toggle.closest('.cm-property-row')!
  expect(row.querySelector('pre, textarea, input, .cm-property-type')).toBeNull()
  fireEvent.click(toggle)
  expect(row.querySelector('pre')?.textContent).toBe('key: value\nids: [1, 2]')
  expect(row.textContent).toContain('Edit in Markdown mode.')
  fireEvent.keyDown(toggle, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(screen.getByLabelText('YAML for people'))
  fireEvent.click(toggle)
  expect(row.querySelector('pre')).toBeNull()
  expect(view.state.doc.toString()).toBe(source)
  const title = screen.getByLabelText('title')
  fireEvent.change(title, { target: { value: 'Edited' } })
  fireEvent.blur(title)
  expect(view.state.doc.toString()).toBe(source.replace('Draft', 'Edited'))
})

it.each(['.inf', '-.inf', '.nan', '1e400'])('keeps %s out of numeric inputs', async raw => {
  const source = '---\nlimit: ' + raw + '\n---\nBody'
  show(source)
  const toggle = await screen.findByLabelText('YAML for limit')
  fireEvent.click(toggle)
  expect(toggle.parentElement?.querySelector('pre')?.textContent).toBe(raw)
  fireEvent.blur(toggle)
  expect(view.state.doc.toString()).toBe(source)
})

it('recognizes image, file and URL strings without fetching external images', async () => {
  const source = '---\ncover: /files/demo.jpg\nbrief: report.pdf\nsite: https://example.org/photo.jpg\n---\nBody'
  const dom = show(source)
  await screen.findByLabelText('Type of cover, Image')
  expect(screen.getByLabelText('Type of brief, File')).toBeTruthy()
  expect(screen.getByLabelText('Type of site, URL')).toBeTruthy()
  expect(dom.querySelector('img[src]')).toBeNull()
  expect(view.state.doc.toString()).toBe(source)
})

it('keeps malformed YAML intact and exposes its source', async () => {
  const source = '---\ninfo: [oops\n---\nBody'
  const dom = show(source)
  await screen.findByRole('button', { name: 'Properties' })
  expect(dom.querySelector('.cm-properties pre')?.textContent).toContain('info: [oops')
  expect(dom.querySelector('.cm-properties input')).toBeNull()
})

async function choose(label: string) {
  press('/')
  await Promise.resolve()
  const options = Array.from(view.dom.querySelectorAll<HTMLButtonElement>('.cm-slashMenuItem'))
  expect(options.some(option => option.textContent === 'Properties')).toBe(false)
  options.find(option => option.textContent === label)!.click()
}

it('places the caret inside a new callout', async () => {
  show('')
  await choose('Callout')
  expect(view.state.doc.toString()).toBe('> [!NOTE]\n> ')
  expect(view.state.selection.main.head).toBe(12)
})

it('offers a math block in Insert and previews a new equation before saving it', async () => {
  const dom = show('')
  await choose('Math block')
  const input = await screen.findByRole('textbox', { name: 'LaTeX' })
  fireEvent.input(input, { target: { value: 'x^2' } })
  await waitFor(() => expect(dom.querySelector('.cm-rendered-DisplayMath msup')).toBeTruthy())
  expect(view.state.sliceDoc()).toBe('')
  fireEvent.keyDown(input, { key: 'Escape' })
  await waitFor(() => expect(input.isConnected).toBe(false))
  expect(dom.querySelector('.cm-rendered-DisplayMath')).toBeNull()
  expect(view.state.sliceDoc()).toBe('')
  await choose('Math block')
  fireEvent.input(await screen.findByRole('textbox', { name: 'LaTeX' }), { target: { value: 'x^2' } })
  const done = await screen.findByText('Done', { selector: 'button' })
  await waitFor(() => expect(done.hasAttribute('disabled')).toBe(false))
  fireEvent.click(done)
  await waitFor(() => expect(view.state.sliceDoc()).toBe('$$\nx^2\n$$'))
  expect(dom.querySelector('.cm-rendered-DisplayMath')).toBeTruthy()
})

it('preserves CRLFs when adding a block between words', async () => {
  show('Before After\r\nNext')
  view.dispatch({ selection: { anchor: 7 } })
  await choose('Math block')
  const input = await screen.findByRole('textbox', { name: 'LaTeX' })
  fireEvent.input(input, { target: { value: 'a +\nb' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(view.state.sliceDoc()).toBe('Before \r\n\r\n$$\r\na +\r\nb\r\n$$\r\n\r\nAfter\r\nNext'))
})

it('inserts raw delimiters for a math block in Markdown', async () => {
  view = new EditorView({ parent: document.body, extensions: [markdownEditor, slashCommandsWithTrigger] })
  await choose('Math block')
  expect(screen.queryByRole('textbox', { name: 'LaTeX' })).toBeNull()
  expect(view.dom.querySelectorAll('.cm-math-line')).toHaveLength(3)
  view.dispatch(view.state.replaceSelection('x^2'))
  expect(view.state.sliceDoc()).toBe('$$\nx^2\n$$')
  expect(view.dom.querySelectorAll('.cm-math-line')).toHaveLength(3)
})

it.each(['\n', '\r\n'])('pairs a standalone math fence and keeps blank lines shaded in Markdown (%j)', eol => {
  const before = 'Before' + eol
  const after = eol + 'After' + eol + eol + ['$$', 'y', '$$'].join(eol)
  view = new EditorView({ doc: before + after, selection: { anchor: before.length },
    parent: document.body, extensions: [markdownEditor] })
  for (const char of '$$') view.dispatch(view.state.replaceSelection(char), { userEvent: 'input.type' })
  const empty = before + '$$' + eol + eol + '$$' + after
  expect(view.state.sliceDoc()).toBe(empty)
  expect(view.state.selection.main.head).toBe(before.length + 2 + eol.length)
  const lines = () => Array.from(view.contentDOM.querySelectorAll('.cm-math-line'), el => el.textContent)
  expect(lines()).toEqual(['$$', '', '$$', '$$', 'y', '$$'])
  view.dispatch(view.state.replaceSelection('a\n \n\nb'), { userEvent: 'input.paste' })
  expect(lines()).toEqual(['$$', 'a', ' ', '', 'b', '$$', '$$', 'y', '$$'])
  view.dispatch({ changes: { from: before.length + 2 + eol.length, to: lineEnd(view.state.doc.line(6)) },
    userEvent: 'delete.backward' })
  expect(view.state.sliceDoc()).toBe(empty)
  expect(lines()).toEqual(['$$', '', '$$', '$$', 'y', '$$'])
})

it('keeps separate math blocks across blank lines without hiding other Markdown', async () => {
  const doc = '$$\n\n$$\n\n$$\na +\n\nb\n$$\n\n$$\n\n~~~\n$$\n~~~\n\n# Still here'
  const dom = show(doc)
  await waitFor(() => expect(dom.querySelectorAll('.cm-rendered-DisplayMath')).toHaveLength(2))
  expect(dom.querySelector('.cm-rendered-DisplayMath')?.textContent).toBe('Equation')
  expect(dom.querySelector('math')).toBeTruthy()
  expect(dom.querySelector('.cm-code-block')?.textContent).toContain('$$')
  expect(dom.querySelector('.cm-preview-h1')?.textContent).toBe('Still here')
})

it.each(['Use $', '\\$', '~~~\n$', '    $', '---\nkey: a\n$\n---'])('leaves literal dollars alone in %j', doc => {
  view = new EditorView({ parent: document.body, doc, extensions: markdownEditor })
  view.dispatch({ selection: { anchor: doc.indexOf('$') + 1 } })
  view.dispatch(view.state.replaceSelection('$'), { userEvent: 'input.type' })
  expect(view.state.sliceDoc()).toBe(doc.replace('$', () => '$$'))
  expect(view.dom.querySelector('.cm-math-preview')).toBeNull()
})

it('opens the same local draft for a typed math fence as for Insert in Visual', async () => {
  show('Before\n\n\nAfter')
  view.dispatch({ selection: { anchor: 8 } })
  for (const char of '$$') view.dispatch(view.state.replaceSelection(char), { userEvent: 'input.type' })
  const input = await screen.findByRole('textbox', { name: 'LaTeX' })
  expect(view.state.sliceDoc()).toBe('Before\n\n\nAfter')
  fireEvent.input(input, { target: { value: 'a +\n\nb' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(input.isConnected).toBe(false))
  expect(view.state.sliceDoc()).toBe('Before\n\n$$\na +\n\nb\n$$\nAfter')
  expect(view.state.selection.main.head).toBe(view.state.sliceDoc().indexOf('After'))
})

it.each(['$$x$$', '$$\na +\n\nb\n$$', '$$\r\nx\r\n$$', '  $$\nx\n  $$  '])('navigates and deletes a whole equation (%j) like a divider', source => {
  const prefix = 'Before\r\n'
  const doc = prefix + source + '\r\nAfter'
  const dom = show(doc)
  const below = doc.indexOf('After')
  const above = 'Before'.length
  for (const [key, from, to] of [['ArrowRight', above, below], ['ArrowLeft', below, above]] as const) {
    view.dispatch({ selection: { anchor: from } })
    press(key)
    const { main } = view.state.selection
    expect(view.state.sliceDoc(main.from, main.to)).toBe(source.trim())
    expect(dom.querySelector('.cm-rendered-DisplayMath.cm-selected-block')).toBeTruthy()
    press(key)
    expect(view.state.selection.main.empty).toBe(true)
    expect(view.state.selection.main.head).toBe(to)
    expect(dom.querySelector('.cm-selected-block')).toBeNull()
  }
  view.dispatch({ selection: { anchor: below } })
  press('Backspace')
  expect(view.state.sliceDoc()).toBe(doc)
  press('Backspace')
  expect(view.state.sliceDoc()).toBe(prefix + 'After')
})

it.each(['  $$x$$  ', '$$\r\nx\r\n$$', '***'])('skips hidden code fences on either side of %j', block => {
  const doc = '~~~js\r\none\r\n~~~\r\n' + block + '\r\n~~~\r\ntwo\r\n~~~'
  show(doc)
  const above = doc.indexOf('one') + 3
  const below = doc.indexOf('two')
  view.dispatch({ selection: { anchor: above } })
  for (const [key, to] of [['ArrowRight', below], ['ArrowLeft', above]] as const) {
    press(key)
    const { from, to: end } = view.state.selection.main
    expect(view.state.sliceDoc(from, end)).toBe(block.trim())
    press(key)
    expect(view.state.selection.main.empty).toBe(true)
    expect(view.state.selection.main.head).toBe(to)
  }
  expect(view.state.sliceDoc()).toBe(doc)
})

it('keeps an empty paragraph between a code block and an equation reachable', () => {
  const doc = '~~~\none\n~~~\n\n$$x$$'
  show(doc)
  view.dispatch({ selection: { anchor: doc.indexOf('one') + 3 } })
  press('ArrowRight')
  expect(view.state.selection.main.empty).toBe(true)
  expect(view.state.selection.main.head).toBe(doc.indexOf('\n\n') + 1)
})

it.each(['$$\nx\n$$', '  $$  \nx\n  $$  '])('keeps typing and pasting outside the first and last fences of %j', doc => {
  show(doc)
  view.dispatch({ selection: { anchor: doc.length } })
  view.dispatch(view.state.replaceSelection('Below'), { userEvent: 'input.type' })
  expect(view.state.sliceDoc()).toBe(doc + '\nBelow')
  view.dispatch({ selection: { anchor: 0 } })
  view.dispatch(view.state.replaceSelection('Above'), { userEvent: 'input.paste' })
  expect(view.state.sliceDoc()).toBe('Above\n' + doc + '\nBelow')
})

it.each(['Backspace', 'Delete'])('selects an equation at a document boundary before %s removes it', key => {
  const doc = '$$\nx\n$$'
  const dom = show(doc)
  view.dispatch({ selection: { anchor: key === 'Backspace' ? doc.length : 0 } })
  press(key)
  expect(view.state.sliceDoc()).toBe(doc)
  expect(dom.querySelector('.cm-rendered-DisplayMath.cm-selected-block')).toBeTruthy()
  press(key)
  expect(view.state.sliceDoc()).toBe('')
})

it('does not pair a closing math fence or treat TeX as a Markdown list', () => {
  const doc = '$$\nx\n\n- y\n$'
  view = new EditorView({ parent: document.body, doc, extensions: markdownEditor, selection: { anchor: doc.length } })
  view.dispatch(view.state.replaceSelection('$'), { userEvent: 'input.type' })
  expect(view.state.sliceDoc()).toBe(doc + '$')
  expect(view.contentDOM.querySelectorAll('.cm-math-line')).toHaveLength(5)
  expect(view.contentDOM.querySelector('.cm-list-hanging-indent')).toBeNull()
})

it('keeps a footnote draft local until confirmed and supports multiline text', async () => {
  show('')
  await choose('Footnote')
  expect(view.state.doc.length).toBe(0)
  const draft = () => view.dom.querySelector<HTMLTextAreaElement>('.cm-footnote-editor textarea')!
  draft().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(view.state.doc.length).toBe(0)
  expect(draft()).toBeNull()
  await choose('Footnote')
  const field = draft()
  field.value = 'First\nSecond'
  field.dispatchEvent(new Event('input'))
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  expect(view.state.doc.toString()).toBe('[^1]\n\n[^1]: First\n    Second')
  expect(view.state.selection.main.head).toBe(4)
})

it('reorders properties, collapses without writing and removes a row', async () => {
  const dom = show('---\none: 1\ntwo: 2\n---\nText')
  await screen.findByRole('button', { name: 'Properties' })
  const click = (label: string) => fireEvent.click(dom.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]:enabled')!)
  click('Properties')
  expect(dom.querySelector('.cm-property-title')?.getAttribute('aria-expanded')).toBe('false')
  click('Properties')
  const action = async (name: string) => {
    fireEvent.keyDown(dom.querySelector('.cm-property-actions')!, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name }))
  }
  await action('Move down')
  expect(view.state.doc.toString()).toBe('---\ntwo: 2\none: 1\n---\nText')
  await waitFor(() => expect(dom.querySelector('.cm-property-actions')?.getAttribute('aria-label')).toBe('Actions for two'))
  await action('Remove property')
  expect(view.state.doc.toString()).toBe('---\none: 1\n---\nText')
})

it('allows typed property values and preserves the previous value until conversion', async () => {
  show('---\nstatus: Draft\n---\nBody')
  const select = await screen.findByRole('button', { name: 'Type of status, Text' })
  fireEvent.keyDown(select, { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Date' }))
  expect(view.state.doc.toString()).toContain('status: Draft')
  const date = await screen.findByPlaceholderText('YYYY-MM-DD')
  fireEvent.change(date, { target: { value: '2026-02-30' } })
  expect(date.getAttribute('aria-invalid')).toBe('true')
  fireEvent.blur(date)
  expect(view.state.doc.toString()).toContain('status: Draft')
  await switchProperty('status, Text', 'Date')
  const retry = await screen.findByPlaceholderText('YYYY-MM-DD')
  fireEvent.change(retry, { target: { value: '2026-12-25' } })
  fireEvent.blur(retry)
  expect(view.state.doc.toString()).toBe('---\nstatus: 2026-12-25\n---\nBody')
})

it('remembers cleared types by document and drops hints after incompatible edits', async () => {
  const open = (id: string, value: string) => {
    view = new EditorView({
      doc: '---\nwhen: ' + value + '\n---\nBody', parent: document.body,
      extensions: [markdownEditor, propertyDocument.of(id), livePreview()],
    })
  }
  open('first', '2026-12-25')
  const field = await screen.findByPlaceholderText('YYYY-MM-DD')
  fireEvent.change(field, { target: { value: '' } })
  fireEvent.blur(field)
  await screen.findByLabelText('Type of when, Date')
  view.destroy()
  open('second', '""')
  await screen.findByLabelText('Type of when, Text')
  view.destroy()
  open('first', '""')
  await screen.findByLabelText('Type of when, Date')
  view.dispatch({ changes: { from: 10, to: 12, insert: 'later' } })
  await screen.findByLabelText('Type of when, Text')
  view.destroy()
  open('first', '""')
  await screen.findByLabelText('Type of when, Text')
})

it('keeps an explicit File choice for an image path without rewriting the source', async () => {
  const doc = '---\nattachment: photo.png # keep\n---\nBody'
  const open = () => new EditorView({
    doc, parent: document.body, extensions: [markdownEditor, propertyDocument.of('file-type'), livePreview()],
  })
  view = open()
  await switchProperty('attachment, Image', 'File')
  await screen.findByLabelText('Type of attachment, File')
  expect(view.state.doc.toString()).toBe(doc)
  view.destroy()
  view = open()
  await screen.findByLabelText('Type of attachment, File')
  expect(view.state.doc.toString()).toBe(doc)
})

it('does not leave the previous URL actionable when the draft is malformed', async () => {
  const source = '---\nsite: https://example.org\n---\nBody'
  show(source)
  const field = await screen.findByLabelText('site')
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  fireEvent.keyDown(field, { key: 'Enter', metaKey: true })
  expect(open).toHaveBeenCalledWith('https://example.org', '_blank', 'noopener,noreferrer')
  fireEvent.input(field, {target: {value: 'fd'}})
  fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
  expect(open).toHaveBeenCalledTimes(1)
  open.mockRestore()
  expect(screen.queryByLabelText('Open https://example.org')).toBeNull()
  expect(screen.getByRole('status').textContent).toContain('https://')
  fireEvent.blur(field)
  expect(view.state.doc.toString()).toBe(source)
})

it('uses the in-app file arrow for embedded workspace media', () => {
  const files = [{ kind: 'file' as const, id: 'clip', label: 'clip.mp4', path: 'clip.mp4',
    contentType: 'video/mp4', url: '/api/workspaces/w/files/clip/content' }]
  const doc = 'Body\n\n![[clip.mp4]]'
  view = new EditorView({ doc, parent: document.body, extensions: [markdownEditor, livePreview(() => files)] })
  const button = view.dom.querySelector('.cm-media-embed .cm-file-open')
  expect(button?.textContent).toContain('clip.mp4')
  expect(button?.querySelector('[data-symbol=arrow-right-02]')).toBeTruthy()
})

it('refreshes embedded image bytes after a replacement without resetting the text or selection', () => {
  const files = [{ kind: 'file' as const, id: 'photo', label: 'photo.png', path: 'photo.png',
    contentType: 'image/png', url: '/api/workspaces/w/files/photo/content', updatedAt: '2026-01-01' }]
  const doc = 'Body\n\n![Photo](photo.png)'
  view = new EditorView({ doc, parent: document.body, extensions: [markdownEditor, livePreview(() => files)] })
  view.dispatch({ selection: { anchor: 2 } })
  const current = () => view.dom.querySelector('img.cm-preview-image')
  const original = current()
  expect(original).toBeTruthy()
  view.dispatch({ effects: previewFilesChanged.of() })
  expect(current()).toBe(original)
  files[0] = { ...files[0], updatedAt: '2026-01-02' }
  view.dispatch({ effects: previewFilesChanged.of() })
  expect(current()).toBeTruthy()
  expect(current()).not.toBe(original)
  expect(view.state.doc.toString()).toBe(doc)
  expect(view.state.selection.main.head).toBe(2)
})

it('refreshes property previews when workspace files arrive and disappear without a document edit', async () => {
  const file = { kind: 'file' as const, id: 'photo', label: 'photo.png', path: 'photo.png', contentType: 'image/png', url: '/api/workspaces/w/files/photo/content' }
  const files: typeof file[] = []
  const doc = '---\ncover: photo.png\n---\nBody'
  view = new EditorView({ doc, parent: document.body, extensions: [markdownEditor, livePreview(() => files)] })
  await screen.findByLabelText('cover')
  await screen.findByText('Image not found')
  files.push(file)
  view.dispatch({ effects: previewFilesChanged.of() })
  await waitFor(() => expect(screen.queryByText('Image not found')).toBeNull())
  files.pop()
  view.dispatch({ effects: previewFilesChanged.of() })
  await screen.findByText('Image not found')
  expect(view.state.doc.toString()).toBe(doc)
})

it('handles missing wiki images, empty-alt references and angle-bracketed URLs', () => {
  const dom = show('![[png]]\n\n![[missing.png#center]]\n\n![][hero]\n\n![alt](<https://example.org/a b.jpg>)\n\n[hero]: missing.jpg')
  const lines = [...dom.querySelectorAll('.cm-image-line')].map(line => line.textContent)
  expect(lines).toHaveLength(3)
  expect(lines[0]).toContain('"missing.png" not found')
  expect(lines[1]).toContain('"missing.jpg" not found')
  expect(dom.querySelectorAll('.cm-image-embed')[1].getAttribute('aria-label')).toContain('hero')
  expect(lines[2]).toContain('"https://example.org/a b.jpg" not found')
  expect(dom.querySelector('img[src]')).toBeNull()
})

it.each([['List', '[a, b]'], ['Text', '"02134"']])('does not offer YAML for %s', async (type, raw) => {
  const doc = '---\nitem: ' + raw + '\n---\nBody'
  show(doc)
  fireEvent.keyDown(await screen.findByLabelText('Type of item, ' + type), { key: 'Enter' })
  await screen.findByRole('menuitem', { name: 'File' })
  expect(screen.queryByRole('menuitem', { name: 'YAML' })).toBeNull()
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  expect(view.state.doc.toString()).toBe(doc)
})

it('leaves a list intact when switching to File and blurring', async () => {
  const doc = '---\nitem: [a, b]\n---\nBody'
  show(doc)
  fireEvent.keyDown(await screen.findByLabelText('Type of item, List'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'File' }))
  fireEvent.blur(await screen.findByLabelText('item'))
  expect(view.state.doc.toString()).toBe(doc)
})

it('keeps a single image field after editing adjacent text', async () => {
  show('---\nauthor: Ann\ncover: photo.png\n---\nBody')
  const author = await screen.findByLabelText('author')
  fireEvent.change(author, { target: { value: 'Jo' } })
  fireEvent.blur(author)
  await waitFor(() => expect(screen.getByLabelText('author')).not.toBe(author))
  expect(screen.getAllByLabelText('cover')).toHaveLength(1)
})

it.each(['\n', '\r\n'])('protects a header at EOF and creates the first body line on input (%j)', eol => {
  const source = ['---', 'a: {b: 1}', '---'].join(eol)
  show(source)
  const end = source.length
  view.dispatch({ selection: { anchor: 0, head: end } })
  expect(view.state.selection.main.from).toBe(end)
  view.dispatch({ changes: { from: 0, to: end }, userEvent: 'delete.selection' })
  expect(view.state.doc.toString()).toBe(source)
  view.dispatch({ ...view.state.replaceSelection('Hello'), userEvent: 'input.type' })
  expect(view.state.doc.toString()).toBe(source + eol + 'Hello')
  expect(view.state.selection.main.head).toBe(view.state.doc.length)
})

async function switchProperty(label: string, type: string) {
  fireEvent.keyDown(await screen.findByLabelText('Type of ' + label), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: type }))
}

it.each(['Escape', 'blur'])('cancels pending checkbox and date conversions on %s', async action => {
  const source = '---\nitems: [one, two]\n---\nBody'
  show(source)
  for (const type of ['Checkbox', 'Date', 'Date and time']) {
    await switchProperty('items, List', type)
    const field = type === 'Checkbox' ? await screen.findByRole('checkbox') : await screen.findByPlaceholderText('YYYY-MM-DD')
    if (action === 'Escape') fireEvent.keyDown(field, { key: action })
    else fireEvent.blur(field)
    await screen.findByLabelText('Type of items, List')
    expect(view.state.doc.toString()).toBe(source)
  }
})

it.each(['2025-03-21', '2025-03-21T13:45'])('clears %s without deleting its key or comment', async value => {
  show('---\nwhen: ' + value + ' # keep\n---\nBody')
  const input = await screen.findByPlaceholderText('YYYY-MM-DD')
  fireEvent.change(input, { target: { value: '' } })
  fireEvent.blur(input)
  expect(view.state.doc.toString()).toBe('---\nwhen: "" # keep\n---\nBody')
  await screen.findByLabelText('Type of when, ' + (value.includes('T') ? 'Date and time' : 'Date'))
  const from = view.state.doc.toString().indexOf('""')
  view.dispatch({ changes: { from, to: from + 2, insert: 'Later' } })
  await screen.findByDisplayValue('Later')
  await screen.findByLabelText('Type of when, Text')
})

it('does not offer conversions that would become mixed or incorrectly named lists', async () => {
  show('---\nsummary: |-\n  first\n  second\n---\nBody')
  fireEvent.keyDown(await screen.findByLabelText('Type of summary, Text'), { key: 'Enter' })
  await screen.findByRole('menuitem', { name: 'Text' })
  expect(screen.queryByRole('menuitem', { name: 'List' })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: 'Tags' })).toBeNull()
})

it.each([['topics', 'List', 'Tags'], ['tags', 'Tags', 'List']])('offers the list type that survives reopening %s', async (name, allowed, excluded) => {
  show('---\n' + name + ': alpha\n---\nBody')
  fireEvent.keyDown(await screen.findByLabelText('Type of ' + name + ', Text'), { key: 'Enter' })
  const option = await screen.findByRole('menuitem', { name: allowed })
  expect(screen.queryByRole('menuitem', { name: excluded })).toBeNull()
  fireEvent.click(option)
  await screen.findByLabelText('Type of ' + name + ', ' + allowed)
  expect(view.state.doc.toString()).toContain(name + ': ["alpha"]')
})

it.each(['2025-02-30', '2025-13-10', '2025-02-10T24:00'])('keeps invalid imported dates editable as text: %s', async value => {
  const doc = '---\ndue: ' + value + '\n---\nBody'
  show(doc)
  const field = await screen.findByLabelText('due')
  expect((field as HTMLTextAreaElement).value).toBe(value)
  fireEvent.blur(field)
  expect(view.state.doc.toString()).toBe(doc)
  expect(screen.getByLabelText('Type of due, Text')).toBeTruthy()
})

it.each([['2025-01-02', 'Date', 'Date and time'], ['2025-01-02T12:34:56', 'Date and time', 'Date']])(
  'does not commit an untouched conversion of %s', async (value, from, to) => {
    const doc = '---\ndue: ' + value + '\n---\nBody'
    show(doc)
    await switchProperty('due, ' + from, to)
    fireEvent.blur(screen.getByPlaceholderText('YYYY-MM-DD'))
    expect(view.state.doc.toString()).toBe(doc)
    await screen.findByLabelText('Type of due, ' + from)
  },
)

it.each(['01234', '1.10', '0x1F', '1e-9'])('preserves the source digits of %s when switching to text', async raw => {
  show('---\nvalue: ' + raw + '\n---\nBody')
  expect((await screen.findByLabelText('value') as HTMLInputElement).value).toBe(raw)
  await switchProperty('value, Number', 'Text')
  expect(view.state.doc.toString()).toBe('---\nvalue: "' + raw + '"\n---\nBody')
})

it.each(['', '  '])('keeps imported block list indentation and quotes on chip edits (%j)', async indent => {
  const doc = '---\ntags:\n' + indent + '- "one"\n' + indent + '- two\nnext: ok\n---\nBody'
  show(doc)
  const field = await screen.findByLabelText('Add to tags')
  fireEvent.change(field, { target: { value: 'three' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(view.state.doc.toString()).toBe(doc.replace('next:', indent + '- three\nnext:'))
  fireEvent.click(await screen.findByLabelText('Remove three'))
  expect(view.state.doc.toString()).toBe(doc)
})

it('does not create a latent draft for an unsupported header', async () => {
  const doc = '---\nmeta: &base {x: 1}\n---\nBody'
  show(doc)
  expect(addProperty(view)).toBe(false)
  view.dispatch({ changes: { from: 0, to: doc.length, insert: '---\nmeta: valid\n---\nBody' } })
  await screen.findByLabelText('meta')
  expect(screen.queryByLabelText('New property name')).toBeNull()
})

it('moves read-only properties with their indented comments but offers no deletion', async () => {
  const meta = 'info:\n  title: hello\n  # local comment\n'
  show('---\n' + meta + 'other: yes\n---\nBody')
  fireEvent.keyDown(await screen.findByLabelText('Actions for info'), { key: 'Enter' })
  const down = await screen.findByRole('menuitem', { name: 'Move down' })
  expect(screen.queryByRole('menuitem', { name: 'Remove property' })).toBeNull()
  fireEvent.click(down)
  expect(view.state.doc.toString()).toBe('---\nother: yes\n' + meta + '---\nBody')
})

it('keeps an empty destination selectable as an image', () => {
  const source = '![Photo]()'
  const dom = show(source)
  const image = dom.querySelector<HTMLElement>('.cm-image-embed')!
  expect(image.getAttribute('aria-label')).toContain('Photo')
  expect(image.textContent).toBe('Image source missing')
  fireEvent.keyDown(image, { key: 'Enter' })
  expect(view.state.selection.main.to).toBe(source.length)
  expect(view.state.selection.main.from).toBe(0)
})

it('preserves adjacent whitespace when toggling a double-clicked math selection', () => {
  show('solve x now')
  view.dispatch({ selection: { anchor: 5, head: 8 } })
  expect(toggleInlineMath(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe('solve $x$ now')
  expect(toggleInlineMath(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe('solve x now')
})
