// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import { Compartment } from '@codemirror/state'
import { replaceAll, SearchQuery, setSearchQuery } from '@codemirror/search'
import { markdownEditor } from '@/features/workspace/editor/setup'
import { livePreview } from '@/lib/editor/live-preview'
import { finishPropertyEdit } from '@/lib/editor/properties'
import { handleModeShortcut } from '@/lib/editor/shortcuts'

Range.prototype.getClientRects ??= () => document.body.getClientRects()
Range.prototype.getBoundingClientRect ??= () => new DOMRect()

const visual = new Compartment()
let view: EditorView
function show(source: string) {
  view = new EditorView({
    doc: '---\n' + source + '\n---\nAlice', parent: document.body,
    extensions: [markdownEditor, visual.of(livePreview())],
  })
}
afterEach(() => { view.destroy(); vi.unstubAllGlobals() })

it('keeps multiline keys and annotated block scalars read-only without locking other rows', async () => {
  show('"first\\nname": Alice\nbio: |- # keep\n  Author\nstatus: draft')
  const before = view.state.doc.toString()
  await screen.findByLabelText('YAML for bio')
  expect(screen.getAllByLabelText('Property name')).toHaveLength(1)
  const field = screen.getByLabelText('status')
  field.focus()
  field.blur()
  expect(view.state.doc.toString()).toBe(before)
})

it.each([false, true])('replaces body matches in Visual and includes YAML in Markdown (regexp %s)', regexp => {
  show('title: Alice')
  const query = new SearchQuery({ search: 'Alice', replace: 'Bob', regexp })
  view.dispatch({ effects: setSearchQuery.of(query) })
  expect(replaceAll(view)).toBe(true)
  expect(view.state.doc.toString()).toBe('---\ntitle: Alice\n---\nBob')
  view.dispatch({ effects: visual.reconfigure([]) })
  expect(replaceAll(view)).toBe(true)
  expect(view.state.doc.toString()).toBe('---\ntitle: Bob\n---\nBob')
})

it.each(['Use latest', 'Keep mine'])('retains typing through a concurrent update until choosing %s', async answer => {
  show('title: Alice')
  const field = await screen.findByLabelText('title')
  field.focus()
  fireEvent.input(field, { target: { value: 'Bob' } })
  const from = view.state.doc.toString().indexOf('Alice')
  view.dispatch({ changes: { from, to: from + 5, insert: 'Eve' } })
  await screen.findByRole('alert')
  expect(document.activeElement).toBe(field)
  expect(screen.getByDisplayValue('Bob')).toBe(field)
  field.blur()
  expect(view.state.doc.line(2).text).toBe('title: Eve')
  fireEvent.click(await screen.findByText(answer))
  const expected = answer === 'Keep mine' ? 'Bob' : 'Eve'
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  expect(view.state.doc.line(2).text).toBe('title: ' + expected)
  expect(screen.getByDisplayValue(expected)).toBeTruthy()
})

it.each(['logo.png', 'https://example.org', 'report.pdf'])('restores %s when an invalid address is dismissed', async value => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  show('link: ' + value)
  const field = await screen.findByLabelText('link')
  field.focus()
  fireEvent.input(field, { target: { value: 'http://bad host/file.png' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(view.state.doc.line(2).text).toBe('link: ' + value)
  expect(screen.getByDisplayValue(value)).toBeTruthy()
})

it('converts quoted text to a URL without retyping the address', async () => {
  show('site: "https://example.org"')
  fireEvent.keyDown(await screen.findByLabelText('Type of site, Text'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'URL' }))
  const field = await screen.findByPlaceholderText('https://…')
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(view.state.doc.line(2).text).toBe('site: https://example.org')
})

it.each(['MacIntel', 'Linux'])('commits the active property before switching modes on %s', async platform => {
  vi.stubGlobal('navigator', { platform })
  const modifier = platform === 'MacIntel' ? { metaKey: true } : { ctrlKey: true }
  show('title: Alice')
  const field = await screen.findByLabelText('title')
  const switchMode = vi.fn(() => view.state.doc.line(2).text)
  view.dom.addEventListener('keydown', event => handleModeShortcut(event, view.dom, () => {
    if (finishPropertyEdit(view)) switchMode()
  }), true)
  field.focus()
  fireEvent.input(field, { target: { value: 'Bob' } })
  fireEvent.keyDown(field, { ...modifier, shiftKey: true, key: 'E' })
  expect(switchMode).toHaveReturnedWith('title: Bob')
})

it('keeps the draft when leaving an invalid URL for the row menu', async () => {
  show('title: Alice')
  fireEvent.click(await screen.findByLabelText('Add property'))
  const name = await screen.findByLabelText('New property name')
  fireEvent.change(name, { target: { value: 'website' } })
  fireEvent.keyDown(screen.getByLabelText('Type of new property, Text'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'URL' }))
  const field = await screen.findByPlaceholderText('https://…')
  fireEvent.input(field, { target: { value: 'https://example.org' } })
  fireEvent.blur(field, { relatedTarget: screen.getByLabelText('Actions for new property') })
  expect(view.state.doc.toString()).not.toContain('website')
  expect(screen.getByDisplayValue('https://example.org')).toBe(field)
  fireEvent.input(field, { target: { value: 'http://' } })
  fireEvent.blur(field)
  expect(view.state.doc.toString()).not.toContain('website')
  expect(screen.getByDisplayValue('website')).toBe(name)
})

it('uses fresh offsets when another property is inserted during typing', async () => {
  show('title: Alice')
  const field = await screen.findByLabelText('title')
  field.focus()
  fireEvent.input(field, { target: { value: 'Bob' } })
  view.dispatch({ changes: { from: 4, insert: 'tags: []\n' } })
  await screen.findByLabelText('Add to tags')
  field.blur()
  expect(view.state.doc.toString()).toBe('---\ntags: []\ntitle: Bob\n---\nAlice')
})

it('keeps focus in the value after renaming a key with Enter', async () => {
  show('title: Alice')
  const name = await screen.findByLabelText('Property name')
  name.focus()
  fireEvent.input(name, { target: { value: 'author' } })
  fireEvent.keyDown(name, { key: 'Enter' })
  const value = await screen.findByLabelText('author')
  expect(document.activeElement).toBe(value)
})

it('keeps unfinished typing attached to a remotely renamed property', async () => {
  show('title: Alice')
  const field = await screen.findByLabelText('title')
  field.focus()
  fireEvent.input(field, { target: { value: 'Bob' } })
  view.dispatch({ changes: { from: 4, to: 9, insert: 'author' } })
  expect(await screen.findByLabelText('author')).toBe(field)
  expect(document.activeElement).toBe(field)
  expect(screen.getByDisplayValue('Bob')).toBe(field)
  expect(screen.getByRole('alert').textContent).toContain('Renamed elsewhere to author')
  field.blur()
  fireEvent.click(await screen.findByText('Keep mine'))
  expect(view.state.doc.toString()).toBe('---\nauthor: Bob\n---\nAlice')
})

it.each([
  ['tags:\n  - first', 'tags: [other]', 'tags: ["first","second"]'],
  ['tags: [first]', 'tags:\n    - other', 'tags:\n    - first\n    - second'],
])('writes Keep mine using the current list format after editing %s', async (before, incoming, expected) => {
  show(before)
  const field = await screen.findByLabelText('Add to tags')
  field.focus()
  fireEvent.input(field, { target: { value: 'second' } })
  view.dispatch({ changes: { from: 4, to: 4 + before.length, insert: incoming } })
  await screen.findByRole('alert')
  field.blur()
  fireEvent.click(await screen.findByText('Keep mine'))
  expect(view.state.doc.toString()).toBe('---\n' + expected + '\n---\nAlice')
})

it('blocks mode changes during a conflict and restores the edit if Visual remounts', async () => {
  show('title: Alice')
  const field = await screen.findByLabelText('title')
  field.focus()
  fireEvent.input(field, { target: { value: 'Bob' } })
  view.dispatch({ changes: { from: 11, to: 16, insert: 'Eve' } })
  await screen.findByRole('alert')
  expect(finishPropertyEdit(view)).toBe(false)
  await screen.findByText('Keep mine')
  view.dispatch({ effects: visual.reconfigure([]) })
  await waitFor(() => expect(screen.queryByLabelText('title')).toBeNull())
  view.dispatch({ effects: visual.reconfigure(livePreview()) })
  expect(await screen.findByDisplayValue('Bob')).toBe(screen.getByLabelText('title'))
  fireEvent.click(screen.getByText('Use latest'))
  await screen.findByDisplayValue('Eve')
  expect(finishPropertyEdit(view)).toBe(true)
})
