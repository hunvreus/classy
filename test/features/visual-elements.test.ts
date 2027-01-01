// @vitest-environment jsdom
import '../fixtures/editor'
import { deleteGroupBackward, deleteToLineStart, selectLineStart, undo } from '@codemirror/commands'
import { formatMarkdownBlock, toggleInlineMath } from '@/lib/editor/markdown-commands'
import { markdownTools } from '@/lib/editor/markdown-tools'
import { lineEnd } from '@/lib/editor/line-endings'
import { addProperty, propertyDocument } from '@/lib/editor/properties'
import { EditorView } from '@codemirror/view'
import { Compartment, EditorState } from '@codemirror/state'
import { afterEach, expect, it, vi } from 'vitest'
import { fireEvent, waitFor, screen } from '@testing-library/react'
import { editorBubbleMenuExtension } from '@/features/workspace/editor/bubble-menu'
import { hoverImage } from '@/lib/editor/file-embed'
import { insertFootnote } from '@/lib/editor/footnotes'
import { markdownEditor } from '@/features/workspace/editor/setup'
import { livePreview } from '@/lib/editor/live-preview'
import { previewFilesChanged } from '@/lib/editor/property-files'
import { toast } from 'sonner'
import { editorPreviewExtension } from '@/lib/editor/preview-extension'
import { wikilinkExtension } from '@/lib/editor/wikilinks'
import { listenForPreviews } from '@/lib/files/viewer'
import { markdownLinkAt, references } from '@/lib/editor/references'
import { slashCommandsWithTrigger } from '@/lib/editor/slash-commands'

HTMLElement.prototype.scrollIntoView ??= () => {}

let view: EditorView

function show(doc: string) {
  view = new EditorView({
    doc, parent: document.body, extensions: [markdownEditor, slashCommandsWithTrigger, livePreview()],
  })
  expect(view.state.doc.toString()).toBe(doc)
  return view.contentDOM
}
afterEach(() => view.destroy())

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

it.each([
  ['[[Page]]', '/page'],
  ['[[Page|Alias]]', '/page'],
  ['[[Page', null],
  ['\\[[Page]]', null],
  ['`[[Page]]`', null],
  ['```\n[[Page]]\n```', null],
  ['[Page](Page.md#Details)', '/page#Details'],
  ['[Page](missing-note.md)', 'missing'],
  ['[Page](missing-note)', 'missing'],
  ['[Page](https://example.org/)', 'external'],
] as const)('only follows a complete, active link in %j', (doc, target) => {
  const navigate = vi.fn()
  const stop = listenForPreviews('space', navigate)
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const error = vi.spyOn(toast, 'error')
  const targets = () => [{ id: 'p', kind: 'note' as const, label: 'Page', path: '', url: '/page', description: '' }]
  const previews = { markdown: true, files: true, links: true, notes: true }
  const localFileContext = { noteId: 'p', workspaceId: 'space' }
  view = new EditorView({
    doc, parent: document.body,
    extensions: [markdownEditor, wikilinkExtension(targets), editorPreviewExtension({ targets, previews, localFileContext })],
  })
  try {
    vi.spyOn(view, 'posAtCoords').mockReturnValue(doc.indexOf('Page') + 1)
    fireEvent.mouseDown(view.contentDOM, { ctrlKey: true })
    expect(open.mock.calls.map(([url]) => url)).toEqual(target === 'external' ? ['https://example.org/'] : [])
    expect(navigate.mock.calls.map(([path]) => path)).toEqual(target?.startsWith('/') ? [target] : [])
    if (target === 'missing') expect(error).toHaveBeenCalledWith('Note not found.')
    else expect(error).not.toHaveBeenCalled()
  } finally {
    stop()
    open.mockRestore()
    error.mockRestore()
  }
})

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
  expect(footnote.title).toBe('Some text.')
  fireEvent.click(footnote)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(view.hasFocus).toBe(true)
  expect(view.state.selection.main.head).toBe(view.state.doc.toString().indexOf('Some text.'))
  expect(dom.querySelector('.cm-footnote-number')?.tagName).toBe('SPAN')
  const back = screen.getByRole('button', { name: 'Return to reference 1' })
  expect(back.title).toBe('Return to reference')
  back.click()
  expect(view.state.selection.main.head).toBe(view.state.doc.toString().indexOf('[^a]'))
})

it('keeps a citation separate from the preceding wiki embed and ordinary reference images', () => {
  const doc = '![[map.png|Map]][^a]. ![Photo][pic] `![[image]][^a]`\n\n[pic]: photo.png\n\n[^a]: Route'
  const dom = show(doc)
  expect(dom.querySelectorAll('.cm-image-embed')).toHaveLength(2)
  expect(markdownLinkAt(view.state, doc.indexOf('Photo'))?.url).toBe('photo.png')
  expect(references(view.state).notes.get('a')?.uses).toEqual([doc.indexOf('[^a]')])
  const ref = screen.getByRole('button', { name: 'Footnote 1' })
  expect(ref.closest('.cm-footnote-citation')?.querySelector('.cm-image-embed')).toBeNull()
  ref.click()
  expect(view.state.selection.main.head).toBe(doc.indexOf('Route'))
  screen.getByRole('button', { name: 'Return to reference 1' }).click()
  expect(view.state.selection.main.head).toBe(doc.indexOf('[^a]'))
  expect(view.state.sliceDoc()).toBe(doc)
})

it('keeps a footnote literal when inline code spans a wiki embed delimiter', () => {
  const dom = show('![[a `b]][^a]`\n\n[^a]: Note')
  expect(references(view.state).notes.get('a')?.uses).toEqual([])
  expect(dom.querySelector('.cm-footnote')).toBeNull()
  expect(dom.querySelector('.cm-embed-label')).toBeNull()
  expect(dom.querySelector('.tok-inline-code')?.textContent).toBe('b]][^a]')
})

it('requires an unescaped wiki closing delimiter before a citation', () => {
  const doc = '![[odd\\]][^a]\n\n![[even\\\\]][^a]\n\n[^a]: Note'
  const dom = show(doc)
  expect(Array.from(dom.querySelectorAll('.cm-embed-label'), el => el.textContent)).toEqual(['even\\\\'])
  expect(references(view.state).notes.get('a')?.uses).toContain(doc.indexOf('[^a]', doc.indexOf('even')))
})

it('distinguishes footnote labels from muted punctuation only in Markdown', () => {
  const preview = new Compartment()
  const doc = [
    'See[^1] and [^Ridge]. `[^literal]` \\[^escaped] [^link](/path)',
    '', '[^1]: First', '[^Ridge]: Second', '', '~~~', '[^code]: Example', '~~~',
  ].join('\n')
  view = new EditorView({ parent: document.body, doc, extensions: [markdownEditor, preview.of([])] })
  const dom = view.contentDOM
  const markers = () => Array.from(dom.querySelectorAll('.cm-footnote-label'), label => [
    label.previousElementSibling?.closest('.tok-meta')?.textContent,
    label.textContent,
    label.nextElementSibling?.closest('.tok-meta')?.textContent,
  ])
  const expected = [['[^', '1', ']'], ['[^', 'Ridge', ']'], ['[^', '1', ']:'], ['[^', 'Ridge', ']:']]
  expect(markers()).toEqual(expected)
  view.dispatch({ effects: preview.reconfigure(livePreview()) })
  expect(markers()).toEqual([])
  expect(dom.querySelectorAll('.cm-footnote')).toHaveLength(2)
  view.dispatch({ effects: preview.reconfigure([]) })
  expect(markers()).toEqual(expected)
  expect(view.state.sliceDoc()).toBe(doc)
})

function typeAtCaret(text: string) {
  view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.type' })
}

it.each([true, false])('reuses a footnote by its exact label or its text with Visual = %s', visual => {
  const doc = 'First[^42] and second[^Ridge].\n\n[^Ridge]: Lunch\n    at the summit\n\n[^42]: Trail map'
  view = new EditorView({ parent: document.body, doc, extensions: [markdownEditor, slashCommandsWithTrigger, visual ? livePreview() : []] })
  view.dispatch({ selection: { anchor: doc.indexOf('.') } })
  typeAtCaret('[')
  typeAtCaret('^')
  const menu = screen.getByRole('listbox', { name: 'Footnotes' })
  const options = () => Array.from(menu.querySelectorAll('[role=option]'), el => el.textContent)
  expect(options()).toMatchObject([expect.stringContaining('[^42]'), expect.stringContaining('[^Ridge]')])
  typeAtCaret('summit')
  expect(options()).toEqual([expect.stringContaining('[^Ridge]')])
  press('Enter')
  const after = doc.replace('second[^Ridge]', 'second[^Ridge][^Ridge]')
  expect(view.state.sliceDoc()).toBe(after)
  expect(view.state.selection.main.head).toBe(after.indexOf('.'))
  expect(menu.isConnected).toBe(false)
  typeAtCaret('[^')
  typeAtCaret('42')
  screen.getByRole('option').click()
  expect(view.state.sliceDoc()).toBe(after.replace('.', '[^42].'))
  if (visual) expect(Array.from(view.dom.querySelectorAll('.cm-footnote'), el => el.textContent)).toEqual(['1', '2', '2', '1'])
})

it.each(['', ']'])('ranks an exact label before partial labels and text, including with an existing closer %j', closer => {
  const doc = 'Here' + closer + '.\n\n[^10]: Route 1\n\n[^01]: First\n\n[^1]: Last'
  show(doc)
  view.dispatch({ selection: { anchor: 4 } })
  typeAtCaret('[^')
  typeAtCaret('1')
  expect(screen.getAllByRole('option')[0].textContent).toContain('[^1]')
  press('Enter')
  expect(view.state.sliceDoc()).toBe(doc.replace('Here' + closer, 'Here[^1]'))
})

it.each([true, false])('accepts a footnote before continuing a Visual list with slash commands = %s', slashCommandsEnabled => {
  const doc = '- List item\n\n[^Map]: Route'
  view = new EditorView({
    parent: document.body, doc, extensions: [markdownEditor, markdownTools({ visual: true, slashCommandsEnabled })],
  })
  view.dispatch({ selection: { anchor: doc.indexOf('\n') } })
  typeAtCaret('[^')
  press('Enter')
  expect(view.state.sliceDoc()).toBe(doc.replace('item', 'item[^Map]'))
})

it('keeps a partial label editable before a closing bracket until the caret leaves', () => {
  const dom = show('Here].\n\n[^1]: One\n\n[^10]: Ten')
  view.dispatch({ selection: { anchor: 4 } })
  typeAtCaret('[^')
  typeAtCaret('1')
  expect(dom.querySelector('.cm-footnote')).toBeNull()
  press('Backspace')
  expect(view.state.sliceDoc()).toBe('Here[^].\n\n[^1]: One\n\n[^10]: Ten')
  typeAtCaret('10')
  press('Escape')
  expect(dom.querySelector('.cm-footnote')).toBeNull()
  view.dispatch({ selection: { anchor: view.state.doc.line(1).text.indexOf('.') } })
  expect(dom.querySelector('.cm-footnote')?.getAttribute('title')).toBe('Ten')
})

it.each([true, false])('leaves text intact if Markdown parses the citation as a link label with Visual = %s', visual => {
  const doc = 'See [RFC]\n\n[^a]: Alpha'
  view = new EditorView({ parent: document.body, doc, extensions: [markdownEditor, visual ? livePreview() : []] })
  view.dispatch({ selection: { anchor: doc.indexOf('\n') } })
  typeAtCaret('[^')
  const menu = screen.getByRole('listbox', { name: 'Footnotes' })
  const error = vi.spyOn(toast, 'error')
  try {
    press('Enter')
    expect(view.state.sliceDoc()).toBe(doc.replace('[RFC]', '[RFC][^'))
    expect(menu.isConnected).toBe(false)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Can’t insert this reference'))
  } finally {
    error.mockRestore()
  }
})

it('keeps footnote suggestions through a tool refresh and closes them on mode change', () => {
  const mode = new Compartment()
  view = new EditorView({
    parent: document.body, doc: 'Here.\n\n[^Map]: Trail',
    extensions: [markdownEditor, mode.of(slashCommandsWithTrigger)],
  })
  typeAtCaret('[^')
  const menu = screen.getByRole('listbox', { name: 'Footnotes' })
  view.dispatch({ effects: mode.reconfigure([slashCommandsWithTrigger, EditorView.lineWrapping]) })
  expect(menu.isConnected).toBe(true)
  view.dispatch({ effects: mode.reconfigure([slashCommandsWithTrigger, livePreview()]) })
  expect(menu.isConnected).toBe(false)
  expect(view.state.doc.line(1).text).toBe('[^Here.')
})

it('dismisses suggestions until a new marker, keeps unmatched text and allows manual definitions', () => {
  const doc = 'Start\n\n[^A]: Alpha'
  show(doc)
  const menu = () => screen.queryByRole('listbox', { name: 'Footnotes' })
  typeAtCaret('[^')
  expect(menu()).toBeTruthy()
  press('Escape')
  typeAtCaret('A')
  expect(menu()).toBeNull()
  typeAtCaret('] ')
  typeAtCaret('[^')
  expect(menu()).toBeTruthy()
  typeAtCaret('none')
  expect(menu()).toBeNull()
  typeAtCaret(']: Body')
  expect(view.state.sliceDoc()).toBe('[^A] [^none]: Body' + doc)
})

it.each([
  ['Escaped \\', ''], ['\x60Example ', '\x60'], ['~~~\n', '\n~~~'], ['---\ntitle: ', '\n---'],
  ['See ', ']: Definition'], ['[', ']]'], ['A $x', '$'], ['[Link](/', ')'],
])('ignores literal or conflicting footnote triggers in %j … %j', (before, after) => {
  const doc = before + after + '\n\n[^A]: Alpha'
  view = new EditorView({ parent: document.body, doc, extensions: [markdownEditor, slashCommandsWithTrigger] })
  view.dispatch({ selection: { anchor: before.length } })
  typeAtCaret('[^')
  expect(screen.queryByRole('listbox', { name: 'Footnotes' })).toBeNull()
  expect(view.state.sliceDoc()).toBe(before + '[^' + after + '\n\n[^A]: Alpha')
})

it.each([true, false])('immediately inserts an empty definition and edits the document with Visual = %s', visual => {
  const doc = 'Here. Later[^42].\n\n[^42]: Trail map\n\n[^Ridge]: Lunch at the summit'
  view = new EditorView({ parent: document.body, doc, extensions: [markdownEditor, visual ? livePreview() : []] })
  view.dispatch({ selection: { anchor: 4, head: 0 } })
  expect(insertFootnote(view)).toBe(true)
  const inserted = doc.replace('Here.', 'Here[^1].') + '\n\n[^1]: '
  expect(view.state.sliceDoc()).toBe(inserted)
  expect(view.state.selection.main.head).toBe(inserted.length)
  expect(view.hasFocus).toBe(true)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('tab')).toBeNull()
  typeAtCaret('First')
  expect(view.state.sliceDoc()).toBe(inserted + 'First')
  if (visual) {
    expect(view.dom.querySelector('.cm-footnote')?.getAttribute('title')).toBe('First')
    screen.getByRole('button', { name: 'Return to reference 1' }).click()
    expect(view.state.selection.main.head).toBe(4)
  }
})

it('keeps typing in the definition when another definition appears and disappears', () => {
  const doc = 'Here[^1].\n\n[^1]: First second'
  const dom = show(doc)
  fireEvent.click(dom.querySelector('.cm-footnote')!)
  const anchor = doc.indexOf('First') + 2
  view.dispatch({ selection: { anchor, head: anchor + 2 } })
  for (const insert of ['\n\n[^a]: Note', '']) {
    view.dispatch({ changes: { from: doc.length, to: view.state.doc.length, insert } })
    expect(view.state.selection.main).toMatchObject({ anchor, head: anchor + 2 })
    expect(view.hasFocus).toBe(true)
  }
})

it('leaves duplicate labels as editable Markdown and omits them from completion until resolved', () => {
  const doc = 'One[^A]. Two[^a].\n\n[^a]: First\n\n[^A]: Second\n\n[^b]: Third'
  const dom = show(doc)
  expect(dom.querySelector('.cm-footnote')).toBeNull()
  expect(dom.textContent).toContain('[^a]: First')
  expect(dom.textContent).toContain('[^A]: Second')
  typeAtCaret('[^')
  const choices = screen.getAllByRole('option')
  expect(choices).toHaveLength(1)
  expect(choices[0].textContent).toContain('[^b]')
  press('Escape')
  view.dispatch({ changes: { from: 0, to: 2 } })
  expect(view.state.sliceDoc()).toBe(doc)
  const duplicate = view.state.sliceDoc().indexOf('[^A]:')
  view.dispatch({ changes: { from: duplicate + 2, to: duplicate + 3, insert: 'C' } })
  expect(dom.querySelectorAll('.cm-footnote')).toHaveLength(2)
})

it('returns to the citation that opened each footnote after edits and renumbering', () => {
  const doc = 'One[^a] two[^b] three[^A] four[^b].\n\n[^a]: First\n    More\n\n[^b]: Second'
  const dom = show(doc)
  const follow = (index: number) => {
    fireEvent.click(dom.querySelectorAll<HTMLButtonElement>('.cm-footnote')[index])
  }
  expect(dom.querySelectorAll('.cm-footnote-definition')).toHaveLength(3)
  follow(2)
  expect(view.state.selection.main.head).toBe(doc.indexOf('First'))
  follow(3)
  view.dispatch({ changes: { from: 0, insert: 'Added[^b] ' } })
  const updated = 'Added[^b] ' + doc
  screen.getByRole('button', { name: 'Return to reference 2' }).click()
  expect(view.state.selection.main.head).toBe(updated.indexOf('[^A]'))
  screen.getByRole('button', { name: 'Return to reference 1' }).click()
  expect(view.state.selection.main.head).toBe(updated.indexOf('[^b].'))
  expect(view.state.sliceDoc()).toBe(updated)
})

it('remembers the exact read-only reference and falls back if that reference disappears', () => {
  const doc = 'First[^n] and another[^n][^n]\n\n[^n]: Reused'
  view = new EditorView({
    doc, parent: document.body,
    extensions: [markdownEditor, livePreview(), EditorState.readOnly.of(true), EditorView.editable.of(false)],
  })
  expect(insertFootnote(view)).toBe(false)
  expect(view.state.sliceDoc()).toBe(doc)
  const back = () => screen.getByRole('button', { name: 'Return to reference 1' }).click()
  back()
  expect(view.state.selection.main.head).toBe(doc.indexOf('[^n]'))
  const second = doc.indexOf('[^n][^n]')
  view.contentDOM.querySelectorAll<HTMLButtonElement>('.cm-footnote')[1].click()
  expect(view.state.selection.main.head).toBe(doc.indexOf('Reused'))
  expect(screen.queryByRole('textbox', { name: 'Footnote text' })).toBeNull()
  back()
  expect(view.state.selection.main.head).toBe(second)
  view.contentDOM.querySelectorAll<HTMLButtonElement>('.cm-footnote')[1].click()
  view.dispatch({ changes: { from: second, to: second + 4 } })
  back()
  expect(view.state.selection.main.head).toBe(doc.indexOf('[^n]'))
})

it('keeps direct edits and returns to a surviving citation if a peer removes the original', () => {
  const doc = 'One[^n] two[^n][^n]\n\n[^n]: Original'
  const dom = show(doc)
  fireEvent.click(dom.querySelectorAll<HTMLButtonElement>('.cm-footnote')[1])
  typeAtCaret('New ')
  const from = doc.indexOf('[^n][^n]')
  view.dispatch({ changes: { from, to: from + 4 } })
  screen.getByRole('button', { name: 'Return to reference 1' }).click()
  expect(view.state.selection.main.head).toBe(doc.indexOf('[^n]'))
  expect(view.state.sliceDoc()).toBe('One[^n] two[^n]\n\n[^n]: New Original')
})

it('protects the visible footnote number when navigating and typing at the definition', () => {
  const doc = 'Here[^a]\n\n[^a]: First'
  const dom = show(doc)
  fireEvent.click(dom.querySelector<HTMLButtonElement>('.cm-footnote')!)
  expect(view.state.selection.main.head).toBe(doc.indexOf('First'))
  view.dispatch({ selection: { anchor: doc.indexOf('[^a]:') }, userEvent: 'select' })
  press('Backspace')
  typeAtCaret('New ')
  expect(view.state.sliceDoc()).toBe(doc.replace('First', 'New First'))
})

it('keeps the hidden footnote prefix on word and line deletion and range replacement', () => {
  const prefix = 'Here[^a].\n\n[^a]: '
  const doc = prefix + 'Alpha bravo'
  const dom = show(doc)
  fireEvent.click(dom.querySelector('.cm-footnote')!)
  deleteGroupBackward(view)
  expect(view.state.sliceDoc()).toBe(doc)
  deleteToLineStart(view)
  expect(view.state.sliceDoc()).toBe(doc)
  view.dispatch({ selection: { anchor: doc.length } })
  deleteToLineStart(view)
  expect(view.state.sliceDoc()).toBe(prefix)
  expect(view.state.selection.main.head).toBe(prefix.length)
  undo(view)
  view.dispatch({ selection: { anchor: doc.length } })
  selectLineStart(view)
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('Alpha bravo')
  typeAtCaret('New')
  expect(view.state.sliceDoc()).toBe(prefix + 'New')
  expect(dom.querySelector('.cm-footnote')?.getAttribute('title')).toBe('New')
})

it('still allows removing an entire definition line with its paragraph break', () => {
  const doc = 'Here[^a].\n\n[^a]: Alpha\n\nBody'
  show(doc)
  view.dispatch({ selection: { anchor: doc.indexOf('[^a]:'), head: doc.indexOf('\n\nBody') + 1 } })
  press('Backspace')
  expect(view.state.sliceDoc()).toBe('Here[^a].\n\n\nBody')
})

it.each([true, false])('separates local typing from insertion and completion in undo, Visual = %s', visual => {
  view = new EditorView({ parent: document.body, doc: 'Here.', extensions: [markdownEditor, visual ? livePreview() : []] })
  addFootnote(4, 'Short')
  undo(view)
  expect(view.state.sliceDoc()).toBe('Here[^1].\n\n[^1]: ')
  undo(view)
  expect(view.state.sliceDoc()).toBe('Here.')
  addFootnote(4, 'Short')
  view.dispatch({ selection: { anchor: 9 } })
  typeAtCaret('[^')
  press('Enter')
  typeAtCaret('Next')
  undo(view)
  expect(view.state.sliceDoc()).toBe('Here[^1].[^1]\n\n[^1]: Short')
  undo(view)
  expect(view.state.sliceDoc()).toBe('Here[^1].[^\n\n[^1]: Short')
})

it.each(['\n', '\r\n'])('exits a Visual definition with an unambiguous paragraph break (%j)', eol => {
  const doc = 'Here[^a].' + eol + eol + '[^a]: Alpha'
  show(doc)
  view.dispatch({ selection: { anchor: doc.length } })
  press('Enter')
  typeAtCaret('Beta')
  expect(view.state.sliceDoc()).toBe(doc + eol + eol + 'Beta')
  expect(view.dom.querySelector('.cm-footnote')?.getAttribute('title')).toBe('Alpha')
})

it('keeps literal Enter and editable definition labels in Markdown', () => {
  const doc = 'Here[^a].\n\n[^a]: Alpha'
  view = new EditorView({ parent: document.body, doc, extensions: [markdownEditor] })
  view.dispatch({ selection: { anchor: doc.length } })
  press('Enter')
  expect(view.state.sliceDoc()).toBe(doc + '\n')
  view.dispatch({ selection: { anchor: doc.length } })
  deleteToLineStart(view)
  expect(view.state.sliceDoc()).toBe('Here[^a].\n\n\n')
})

it.each([true, false])('never swallows the next citation while typing a partial label, Visual = %s', visual => {
  const doc = 'Text[^1].\n\n[^1]: Note'
  view = new EditorView({ parent: document.body, doc, extensions: [markdownEditor, visual ? livePreview() : []] })
  view.dispatch({ selection: { anchor: 4 } })
  typeAtCaret('[^')
  expect(screen.getByRole('option').textContent).toContain('[^1]')
  press('Escape')
  typeAtCaret('2')
  expect(view.state.sliceDoc()).toBe('Text[^2[^1].\n\n[^1]: Note')
  expect(references(view.state).notes.get('1')?.uses).toEqual([7])
  expect(view.dom.querySelectorAll(visual ? '.cm-footnote' : '.cm-footnote-label')).toHaveLength(visual ? 1 : 2)
  if (visual) expect(view.dom.querySelector('.cm-footnote-return')).not.toBeNull()
})

it('keeps a bracket inside a malformed label as literal Markdown', () => {
  const doc = 'Text[^a[b].\n\n[^a[b]: Note'
  const dom = show(doc)
  expect(references(view.state).notes.size).toBe(0)
  expect(dom.textContent).toContain('[^a[b]: Note')
  expect(view.state.sliceDoc()).toBe(doc)
})

it.each([true, false])('accepts a footnote after inline code and rejects one inside it, Visual = %s', visual => {
  const doc = 'Use `id`.'
  view = new EditorView({ parent: document.body, doc, extensions: [markdownEditor, visual ? livePreview() : []] })
  expect(insertFootnote(view, 6)).toBe(false)
  view.dispatch({ selection: { anchor: 4, head: 8 } })
  expect(insertFootnote(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe('Use `id`[^1].\n\n[^1]: ')
})

it('dismisses a rejected slash command while keeping the query', async () => {
  const doc = '\n\n~~~\nunfinished'
  show(doc)
  press('/')
  await Promise.resolve()
  typeAtCaret('footnote')
  expect(view.dom.querySelector('.cm-slashMenuItem')?.textContent).toBe('Footnote')
  press('Enter')
  expect(view.state.sliceDoc()).toBe('/footnote' + doc)
  expect(view.dom.querySelector('.cm-slashMenuItem')).toBeNull()
})

it('keeps CRLF, tabs and trailing spaces while both writers edit the same definition', () => {
  const doc = 'Here[^a]\r\n\r\n[^a]: First\r\n\tOriginal  '
  const dom = show(doc)
  const before = view.state.doc
  fireEvent.click(dom.querySelector<HTMLButtonElement>('.cm-footnote')!)
  expect(view.state.doc).toBe(before)
  typeAtCaret('New ')
  const from = view.state.sliceDoc().indexOf('Original')
  view.dispatch({ changes: { from, to: from + 8, insert: 'Updated' } })
  expect(view.state.selection.main.head).toBe(doc.indexOf('First') + 4)
  expect(view.state.sliceDoc()).toBe(doc.replace('First', 'New First').replace('Original', 'Updated'))
  expect(dom.querySelector('.cm-footnote')?.getAttribute('title')).toBe('New First\nUpdated  ')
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

it.each(['\n', '\r\n'])('keeps literal math fences outside a formatting edit (%j)', eol => {
  const doc = ['```txt', '$$', '```', '', 'Prose', '', '$$', 'x', '$$'].join(eol)
  show(doc)
  const from = doc.indexOf('Prose')
  view.dispatch({ selection: { anchor: from, head: from + 5 } })
  expect(formatMarkdownBlock(view, 'heading-1')).toBe(true)
  expect(view.state.sliceDoc()).toBe(doc.replace('Prose', '# Prose'))
  const at = view.state.sliceDoc().lastIndexOf('x')
  view.dispatch({ selection: { anchor: at, head: at + 1 } })
  expect(formatMarkdownBlock(view, 'text')).toBe(true)
  expect(view.state.sliceDoc()).toBe(doc.replace('Prose', '# Prose').replace(['$$', 'x', '$$'].join(eol), 'x'))
})

it.each([
  ['***foo***', '***fo***', '***oo***'],
  ['**[foo](https://a.test)**', '**[fo](https://a.test)**', '**[oo](https://a.test)**'],
  ['[*a*](https://a.test)', '', ''],
  ['__[**a🌟**](path)__', '__[**a**](path)__', '__[**🌟**](path)__'],
  ['*left **end***', '*left **en***', '*eft **end***'],
])('deletes visible characters through nested markers in %s', (source, back, forward) => {
  show('Text ' + source + ' end')
  view.dispatch({ selection: { anchor: 5 + source.length } })
  press('Backspace')
  expect(view.state.sliceDoc()).toBe('Text ' + back + ' end')
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'Text ' + source + ' end' }, selection: { anchor: 5 } })
  press('Delete')
  expect(view.state.sliceDoc()).toBe('Text ' + forward + ' end')
})

it.each(['```\nx\n```', '    x', 'A `x` example'])('leaves literal code alone when applying inline math to %j', doc => {
  show(doc)
  const anchor = doc.indexOf('x')
  view.dispatch({ selection: { anchor, head: anchor + 1 } })
  expect(toggleInlineMath(view)).toBe(false)
  expect(view.state.sliceDoc()).toBe(doc)
})

it.each(['> ', '> > '])('unwraps code inside %j without duplicating its quote markers', prefix => {
  const doc = [prefix + '```', prefix + 'code', prefix + '```'].join('\n')
  show(doc)
  view.dispatch({ selection: { anchor: doc.indexOf('code') + 4 } })
  press('Delete')
  expect(view.state.sliceDoc()).toBe(prefix + 'code')
})

it('keeps slash input on a separate line at a display math boundary', () => {
  const doc = '$$\nx\n$$'
  show(doc)
  press('/')
  expect(view.state.sliceDoc()).toBe('/\n' + doc)
  expect(view.state.selection.main.head).toBe(1)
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

it('keeps single-word footnotes plain and preserves the definition after deleting the last reference', () => {
  const dom = show('a[^x]b[^x]\n\n[^x]: Plain')
  expect(dom.querySelector('.cm-footnote-definition .tok-url')).toBeNull()
  expect(dom.querySelectorAll('.cm-footnote')).toHaveLength(2)
  view.dispatch({ changes: { from: 1, to: 5 }, userEvent: 'delete' })
  expect(view.state.doc.toString()).toBe('ab[^x]\n\n[^x]: Plain')
  view.dispatch({ changes: { from: 2, to: 6 }, userEvent: 'delete' })
  expect(view.state.sliceDoc()).toBe('ab\n\n[^x]: Plain')
  expect(dom.querySelector('.cm-footnote-return')).toBeNull()
  typeAtCaret('[^')
  expect(screen.getByRole('option').textContent).toContain('Plain')
})

it.each(['\n', '\r\n'])('preserves adjacent definitions and their separators (%j)', eol => {
  const markers = 'Body[^1][^2]'
  show([markers, '', '[^1]: One', '', '[^2]: Two'].join(eol))
  view.dispatch({ changes: { from: 4, to: markers.length }, userEvent: 'delete' })
  expect(view.state.sliceDoc()).toBe(['Body', '', '[^1]: One', '', '[^2]: Two'].join(eol))
})

it('leaves definitions beyond the initial Markdown parse untouched', () => {
  const middle = ('A paragraph of body text. '.repeat(12) + '\n\n').repeat(18)
  show('Body[^1][^2]\n\n[^1]: Keep\n\n' + middle + 'End[^1]\n\n[^2]: Retained')
  view.dispatch({ changes: { from: 4, to: 12 }, userEvent: 'delete' })
  expect(view.state.doc.toString()).toBe('Body\n\n[^1]: Keep\n\n' + middle + 'End[^1]\n\n[^2]: Retained')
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

it('hides the image toolbar with no available actions on read-only notes', async () => {
  const doc = '![Photo](https://example.invalid/test.png)'
  const actions = new Compartment()
  const menu = (commentEnabled: boolean) => editorBubbleMenuExtension({ commentEnabled, formattingEnabled: false })
  view = new EditorView({
    doc, parent: document.body, extensions: [markdownEditor, livePreview(), actions.of(menu(false)),
      EditorState.readOnly.of(true), EditorView.editable.of(false)],
  })
  view.dispatch({ effects: hoverImage.of({ from: 0, to: doc.length }) })
  const toolbar = () => view.dom.querySelector('.cm-editorBubbleMenu:not([hidden])')
  expect(toolbar()).toBeNull()
  view.dispatch({ effects: actions.reconfigure(menu(true)) })
  await waitFor(() => expect(toolbar()?.textContent).toContain('Comment'))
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

it.each([
  ['ArrowLeft', 'input.paste', 'Before', 'Before\r\n![[photo.png]]'],
  ['ArrowUp', 'input.type', 'Before', 'Before\r\n![[photo.png]]'],
  ['ArrowRight', 'input.type', 'After', '![[photo.png]]\r\nAfter'],
  ['ArrowDown', 'input.paste', 'After', '![[photo.png]]\r\nAfter'],
])('keeps a standalone image on its own line after %s', (key, action, text, expected) => {
  const prefix = '---\r\ntitle: Image\r\n---\r\n'
  const doc = prefix + '![[photo.png]]'
  const dom = show(doc)
  dom.querySelector<HTMLElement>('.cm-image-embed')!.click()
  press(key)
  expect(view.state.selection.main.empty).toBe(true)
  expect(view.state.sliceDoc()).toBe(doc)
  view.dispatch(view.state.replaceSelection(text), { userEvent: action })
  expect(view.state.sliceDoc()).toBe(prefix + expected)
  expect(view.state.selection.main.head).toBe(prefix.length + expected.indexOf(text) + text.length)
})

it.each(['ArrowLeft', 'ArrowRight'])('Enter creates a single editable line at the %s image edge', key => {
  const doc = '![Photo](photo.png)'
  const dom = show(doc)
  dom.querySelector<HTMLElement>('.cm-image-embed')!.click()
  press(key)
  press('Enter')
  view.dispatch(view.state.replaceSelection('Text'), { userEvent: 'input.type' })
  expect(view.state.sliceDoc()).toBe(key === 'ArrowLeft' ? 'Text\n' + doc : doc + '\nText')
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
  fireEvent.click(options.find(option => option.textContent === label)!)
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

it('keeps the Footnote command anchored when a collaborator types above it', async () => {
  show('Above\n\n')
  view.dispatch({ selection: { anchor: 7 } })
  press('/')
  await Promise.resolve()
  view.dispatch(view.state.replaceSelection('foot'))
  view.dispatch({ changes: { from: 0, insert: 'Added ' } })
  const item = view.dom.querySelector<HTMLButtonElement>('.cm-slashMenuItem')!
  expect(item?.textContent).toBe('Footnote')
  fireEvent.click(item!)
  expect(view.state.sliceDoc()).toBe('Added Above\n\n[^1]\n\n[^1]: ')
  expect(view.state.selection.main.head).toBe(view.state.doc.length)
  expect(view.dom.querySelector('.cm-slashMenuItem')).toBeNull()
  expect(screen.queryByRole('textbox', { name: 'Footnote text' })).toBeNull()
})

function addFootnote(pos: number, text: string) {
  view.dispatch({ selection: { anchor: pos } })
  expect(insertFootnote(view)).toBe(true)
  typeAtCaret(text)
}

it.each(['\n', '\r\n'])('appends the definition without reordering labels and keeps multiline typing inside it (%j)', eol => {
  const paragraph = 'First[^source]. Middle. Last[^1]. Again[^SOURCE].'
  const first = '[^source]: First' + eol + '    Continued'
  const last = '  [^1]: Last'
  const gap = eol + eol
  const doc = [paragraph, first, last].join(gap)
  const dom = show(doc)
  addFootnote(paragraph.indexOf('. Last'), 'Middle')
  fireEvent.keyDown(view.contentDOM, { key: 'Enter', shiftKey: true })
  typeAtCaret('More')
  expect(view.state.sliceDoc()).toBe([
    paragraph.replace('Middle.', 'Middle[^2].'), first, last, '[^2]: Middle' + eol + '    More',
  ].join(gap))
  expect(view.state.selection.main.head).toBe(view.state.doc.length)
  expect(Array.from(dom.querySelectorAll('.cm-footnote'), el => el.textContent)).toEqual(['1', '2', '3', '1'])
  expect(Array.from(dom.querySelectorAll('.cm-footnote-number'), el => el.textContent)).toEqual(['1', '3', '2'])
  expect(dom.querySelectorAll('.cm-footnote-definition')).toHaveLength(5)
})

it.each([
  '[^a]: First\n\n[^b]: Second\n\nClosing paragraph.',
  '[^b]: Second\n\n[^a]: First',
])('preserves a custom footnote layout and appends the new definition after %j', tail => {
  const doc = 'New. First[^a]. Second[^b].\n\n' + tail
  show(doc)
  addFootnote(3, 'New')
  expect(view.state.sliceDoc()).toBe(doc.replace('New.', 'New[^1].') + '\n\n[^1]: New')
})

it('inserts before a citation at the caret and skips reserved numeric footnote labels', () => {
  const doc = 'Text[^1] and [^3].\r\n\r\n[^3]: Last\r\n'
  show(doc)
  addFootnote(doc.indexOf('[^3]'), 'First')
  expect(view.state.sliceDoc()).toBe('Text[^1] and [^2][^3].\r\n\r\n[^3]: Last\r\n\r\n[^2]: First\r\n')
})

it.each(['\n', '\r\n'])('allocates labels from real definitions and citations only (%j)', eol => {
  const doc = [
    'Here. Unresolved[^1]. Named[^Ridge]. Leading zero[^03].',
    '', 'Inline `[^3]`, escaped \\[^3], math $[^3]$, and a [^3](link).',
    '', '~~~', '[^3]: This is an example', '~~~',
    '', '[^2]: Unreferenced', '', '[^Ridge]: Summit', '', '[^03]: Separate',
  ].join(eol)
  show(doc)
  addFootnote(4, 'New')
  expect(view.state.sliceDoc()).toBe(doc.replace('Here.', 'Here[^3].') + eol + eol + '[^3]: New')
})

it('leaves literal code alone when inserting a footnote', () => {
  const doc = '~~~\nLiteral\n~~~'
  show(doc)
  expect(insertFootnote(view, doc.indexOf('Literal') + 1)).toBe(false)
  expect(view.state.sliceDoc()).toBe(doc)
})

it('leaves the note untouched if an unclosed block would swallow the definition', () => {
  const doc = 'Text\n\n```\nunfinished'
  show(doc)
  const error = vi.spyOn(toast, 'error')
  try {
    insertFootnote(view)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('block'))
    expect(view.state.sliceDoc()).toBe(doc)
    view.dispatch({ changes: { from: doc.length, insert: '\n```' } })
    addFootnote(0, 'Keep this')
    expect(view.state.sliceDoc()).toBe('[^1]' + doc + '\n```\n\n[^1]: Keep this')
  } finally {
    error.mockRestore()
  }
})

it('inserts both halves from the slash menu on an empty page in one undo step', async () => {
  show('')
  await choose('Footnote')
  expect(view.state.sliceDoc()).toBe('[^1]\n\n[^1]: ')
  expect(view.state.selection.main.head).toBe(view.state.doc.length)
  expect(view.hasFocus).toBe(true)
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.keyDown(view.contentDOM, { key: 'z', ctrlKey: true })
  expect(view.state.sliceDoc()).toBe('/')
})

it('reserves labels used by duplicate definitions even without a citation', () => {
  show('Text\n\n[^1]: One\n\n[^1]: Two')
  addFootnote(4, 'New')
  expect(view.state.sliceDoc()).toBe('Text[^2]\n\n[^1]: One\n\n[^1]: Two\n\n[^2]: New')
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
