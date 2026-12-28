// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import { Compartment, type Extension } from '@codemirror/state'
import * as Y from 'yjs'
import { parse } from 'yaml'
import { previewFilesChanged, propertyFiles } from '@/lib/editor/property-files'
import { markdownEditor } from '@/features/workspace/editor/setup'
import { livePreview } from '@/lib/editor/live-preview'
import { addProperty, finishPropertyEdit } from '@/lib/editor/properties'
import { handleModeShortcut } from '@/lib/editor/shortcuts'
import { classyCollab } from '@/vendor/y-codemirror-next/classy-collab'

HTMLElement.prototype.scrollIntoView ??= () => {}
Range.prototype.getClientRects ??= () => document.body.getClientRects()
Range.prototype.getBoundingClientRect ??= () => new DOMRect()

const visual = new Compartment()
let view: EditorView
let local: Y.Doc
let peer: Y.Doc

function openNote(doc = '---\ntitle: Alice\n---\nBody', extra: Extension = []) {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  local = new Y.Doc()
  peer = new Y.Doc()
  const content = local.getText('content')
  content.insert(0, doc)
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(local))
  view = new EditorView({
    parent: document.body, doc,
    extensions: [markdownEditor, extra, visual.of(livePreview()), classyCollab(content, null)],
  })
}

function replace(before: string, after: string) {
  const content = peer.getText('content')
  const at = content.toString().indexOf(before)
  expect(at).toBeGreaterThanOrEqual(0)
  content.delete(at, before.length)
  content.insert(at, after)
  Y.applyUpdate(local, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(local)))
}

async function type(label = 'title', value = 'Bob') {
  const field = await screen.findByLabelText(label)
  field.focus()
  fireEvent.input(field, { target: { value } })
  return field
}

function check(doc: string) {
  expect(view.state.doc.toString()).toBe(doc)
  expect(local.getText('content').toString()).toBe(doc)
}

afterEach(() => {
  view.destroy()
  local.destroy()
  peer.destroy()
  vi.unstubAllGlobals()
})

it.each(['', '# note\n', '  # imported\n\n'])('adds inside existing fences around %j', async source => {
  openNote('---\n' + source + '---\nBody')
  expect(addProperty(view)).toBe(true)
  fireEvent.change(await screen.findByLabelText('New property name'), { target: { value: 'author' } })
  const field = await type('New property value', 'Ann')
  field.blur()
  check('---\n' + source + 'author: Ann\n---\nBody')
})

it.each(['\n', '\r\n'])('keeps the source indentation of folded list items with %j', async newline => {
  const original = '---\ntags:\n  - "first\n    continued"\n  - second\n---\nBody'.replaceAll('\n', newline)
  openNote(original)
  const field = await type('Add to tags', 'third')
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(parse(view.state.doc.toString().split('---')[1])).toEqual({ tags: ['first continued', 'second', 'third'] })
  check(original.replace('second', 'second' + newline + '  - third'))
})

it('commits against an updated header before React has rendered it', async () => {
  openNote('---\ntitle: Alice\nauthor: A\n---\nBody')
  await type()
  replace('author: A', 'author: Bruno')
  expect(finishPropertyEdit(view)).toBe(true)
  check('---\ntitle: Bob\nauthor: Bruno\n---\nBody')
})

it('stages a conflict when blur and the incoming change share a turn', async () => {
  openNote()
  await type()
  replace('Alice', 'Eve')
  expect(finishPropertyEdit(view)).toBe(false)
  fireEvent.click(await screen.findByText('Keep mine'))
  check('---\ntitle: Bob\n---\nBody')
})

it('keeps the local name during concurrent renames', async () => {
  openNote()
  const field = await type('Property name', 'author')
  replace('title', 'writer')
  await screen.findByRole('alert')
  expect(screen.getByDisplayValue('author')).toBe(field)
  field.blur()
  fireEvent.click(await screen.findByText('Keep mine'))
  check('---\nauthor: Alice\n---\nBody')
})

it.each(['title: [', 'title: Alice\nnew', 'title: Alice\ntitle: Eve'])('recovers input after invalid YAML %j', async invalid => {
  openNote()
  await type()
  replace('title: Alice', invalid)
  await screen.findByText(/Edit these properties/)
  expect(finishPropertyEdit(view)).toBe(false)
  replace(invalid, 'title: Eve')
  const field = await screen.findByLabelText('title')
  expect(screen.getByDisplayValue('Bob')).toBe(field)
  field.focus()
  field.blur()
  fireEvent.click(await screen.findByText('Keep mine'))
  check('---\ntitle: Bob\n---\nBody')
})

it.each(['', 'author: Alice\n'])('recovers a removed row without overwriting %j', async replacement => {
  openNote()
  const field = await type()
  replace('title: Alice\n', replacement)
  await screen.findByRole('alert')
  expect(screen.getByDisplayValue('Bob')).toBe(field)
  expect(finishPropertyEdit(view)).toBe(false)
  fireEvent.click(await screen.findByText('Restore property'))
  check('---\n' + replacement + 'title: Bob\n---\nBody')
})

it('keeps an explicit resolution available across a remote undo', async () => {
  openNote()
  const field = await type()
  replace('Alice', 'Eve')
  await screen.findByRole('alert')
  field.blur()
  await screen.findByText('Keep mine')
  replace('Eve', 'Alice')
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Alice'))
  expect(finishPropertyEdit(view)).toBe(false)
  fireEvent.click(screen.getByText('Keep mine'))
  check('---\ntitle: Bob\n---\nBody')
})

async function remountDraft() {
  view.dispatch({ effects: visual.reconfigure([]) })
  await waitFor(() => expect(screen.queryByLabelText('New property name')).toBeNull())
  view.dispatch({ effects: visual.reconfigure(livePreview()) })
}

it('retains the name and typed value of a new property across remounts', async () => {
  openNote()
  fireEvent.click(await screen.findByLabelText('Add property'))
  const name = await screen.findByLabelText('New property name')
  fireEvent.change(name, { target: { value: 'author' } })
  await type('New property value', 'Ann')
  name.focus()
  await remountDraft()
  expect(await screen.findByDisplayValue('author')).toBe(screen.getByLabelText('New property name'))
  expect(screen.getByDisplayValue('Ann')).toBe(screen.getByLabelText('New property value'))
})

it('keeps the edited date and time when a conflict remounts', async () => {
  openNote('---\ndue: 2026-04-20T12:00\n---\nBody')
  const field = await type('due time', '14:35')
  replace('2026-04-20', '2026-04-23')
  await screen.findByRole('alert')
  field.blur()
  await screen.findByText('Keep mine')
  view.dispatch({ effects: visual.reconfigure([]) })
  await waitFor(() => expect(screen.queryByLabelText('due')).toBeNull())
  view.dispatch({ effects: visual.reconfigure(livePreview()) })
  expect(await screen.findByDisplayValue('14:35')).toBe(screen.getByLabelText('due time'))
  fireEvent.click(screen.getByText('Keep mine'))
  check('---\ndue: 2026-04-20T14:35\n---\nBody')
})

it('finishes editing when switching modes from the portaled calendar', async () => {
  openNote('---\ndue: 2026-04-20\n---\nBody')
  await type('due', '2026-04-25')
  const picker = await screen.findByRole('dialog')
  picker.querySelector('button')!.focus()
  expect(picker.contains(document.activeElement)).toBe(true)
  let switched = false
  vi.stubGlobal('navigator', { platform: 'MacIntel' })
  const handler = (event: KeyboardEvent) => handleModeShortcut(event, view.dom, () => { switched = finishPropertyEdit(view) })
  document.addEventListener('keydown', handler, true)
  try {
    fireEvent.keyDown(document.activeElement!, { key: 'E', shiftKey: true, metaKey: true })
    expect(switched).toBe(true)
  } finally {
    document.removeEventListener('keydown', handler, true)
  }
  check('---\ndue: 2026-04-25\n---\nBody')
})

it('keeps the picked day across blur while resolving a concurrent date change', async () => {
  openNote('---\ndue: 2026-04-20\n---\nBody')
  const field = await type('due', '2026-04-21')
  replace('2026-04-20', '2026-04-23')
  await screen.findByRole('alert')
  const picker = await screen.findByRole('dialog')
  const chosen = [...picker.querySelectorAll('button')].find(day => day.textContent === '25')!
  chosen.focus()
  fireEvent.click(chosen)
  await screen.findByText('Keep mine')
  field.blur()
  await waitFor(() => expect((field as HTMLInputElement).value).toBe('2026-04-25'))
  fireEvent.click(screen.getByText('Keep mine'))
  check('---\ndue: 2026-04-25\n---\nBody')
})

it('explains a duplicate property name that arrives after a rename conflict', async () => {
  openNote()
  const field = await type('Property name', 'author')
  replace('title', 'writer')
  await screen.findByRole('alert')
  field.blur()
  await screen.findByText('Keep mine')
  replace('writer: Alice', 'writer: Alice\nauthor: Bob')
  await screen.findByText('Name already used.')
  expect(screen.getByText('Keep mine').hasAttribute('disabled')).toBe(true)
  check('---\nwriter: Alice\nauthor: Bob\n---\nBody')
})

async function draftOf(type: string) {
  openNote()
  fireEvent.click(await screen.findByLabelText('Add property'))
  const select = await screen.findByRole('button', { name: 'Type of new property, Text' })
  fireEvent.keyDown(select, { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: type }))
  return screen.getByLabelText('New property name')
}

it.each([
  ['URL', 'https://…', 'https://'],
  ['Date', 'YYYY-MM-DD', '2025-02-31'],
])('does not resurrect a dismissed invalid %s when reopening Visual mode', async (type, placeholder, invalid) => {
  const name = await draftOf(type)
  fireEvent.change(name, { target: { value: 'field' } })
  const field = await screen.findByPlaceholderText(placeholder)
  field.focus()
  fireEvent.input(field, { target: { value: invalid } })
  field.blur()
  await waitFor(() => expect(field).toHaveProperty('value', ''))
  await remountDraft()
  expect(await screen.findByDisplayValue('field')).toBe(screen.getByLabelText('New property name'))
  expect(screen.getByPlaceholderText(placeholder)).toHaveProperty('value', '')
  check('---\ntitle: Alice\n---\nBody')
})

it('restores number validation with an unfinished draft when the widget remounts', async () => {
  const name = await draftOf('Number')
  fireEvent.change(name, { target: { value: 'count' } })
  await type('New property value', 'not a number')
  name.focus()
  await remountDraft()
  const field = await screen.findByDisplayValue('not a number')
  expect(field.getAttribute('aria-invalid')).toBe('true')
  field.focus()
  fireEvent.input(field, { target: { value: '42' } })
  await waitFor(() => expect(field.getAttribute('aria-invalid')).not.toBe('true'))
  field.blur()
  check('---\ntitle: Alice\ncount: 42\n---\nBody')
})

it('does not join separate lines into a number when leaving a type change', async () => {
  const doc = '---\ntitle: "12\\n34"\n---\nBody'
  openNote(doc)
  fireEvent.keyDown(await screen.findByLabelText('Type of title, Text'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Number' }))
  const field = screen.getByLabelText('title')
  field.focus()
  field.blur()
  check(doc)
})

it('protects a multiline draft from single-line list conversion', async () => {
  openNote()
  fireEvent.click(await screen.findByLabelText('Add property'))
  const field = await type('New property value', 'first\nsecond')
  const select = screen.getByRole('button', { name: 'Type of new property, Text' })
  fireEvent.keyDown(select, { key: 'Enter' })
  await screen.findByRole('menuitem', { name: 'Number' })
  expect(screen.queryByRole('menuitem', { name: 'Tags' })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: 'List' })).toBeNull()
  expect(field).toHaveProperty('value', 'first\nsecond')
})

it.each([false, true])('retains a day picked before the name is set (remount %s)', async remount => {
  await draftOf('Date')
  const field = await screen.findByPlaceholderText('YYYY-MM-DD')
  field.focus()
  const picker = await screen.findByRole('dialog')
  const day = [...picker.querySelectorAll('button')].find(button => button.textContent === '12')!
  day.focus()
  fireEvent.click(day)
  const selected = (field as HTMLInputElement).value
  expect(selected).toMatch(/^\d{4}-\d\d-12$/)
  if (remount) await remountDraft()
  const name = await screen.findByLabelText('New property name')
  name.focus()
  fireEvent.change(name, { target: { value: 'due' } })
  const date = screen.getByPlaceholderText('YYYY-MM-DD')
  expect((date as HTMLInputElement).value).toBe(selected)
  date.focus()
  date.blur()
  check('---\ntitle: Alice\ndue: ' + selected + '\n---\nBody')
})

it('does not silently turn an unfinished text value into false when tabbing past a checkbox', async () => {
  openNote()
  fireEvent.click(await screen.findByLabelText('Add property'))
  const field = await type('New property value', 'undecided')
  const trigger = screen.getByLabelText('Type of new property, Text')
  trigger.focus()
  field.blur()
  fireEvent.keyDown(trigger, { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Checkbox' }))
  const name = screen.getByLabelText('New property name')
  fireEvent.change(name, { target: { value: 'ready' } })
  const box = await screen.findByRole('checkbox')
  box.focus()
  box.blur()
  check('---\ntitle: Alice\n---\nBody')
  fireEvent.keyDown(screen.getByLabelText('Type of new property, Checkbox'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Text' }))
  expect(screen.getByLabelText('New property value')).toHaveProperty('value', 'undecided')
})

it('retains a checkbox selected before entering the name', async () => {
  const name = await draftOf('Checkbox')
  const box = await screen.findByRole('checkbox')
  fireEvent.click(box)
  name.focus()
  fireEvent.change(name, { target: { value: 'approved' } })
  box.focus()
  box.blur()
  check('---\ntitle: Alice\napproved: true\n---\nBody')
})

it('shows the checked value that Keep mine will write', async () => {
  openNote('---\nready: false\n---\nBody')
  const box = await screen.findByRole('checkbox', { name: 'ready' })
  replace('ready: false', 'ready: pending')
  fireEvent.click(box)
  const keep = await screen.findByText('Keep mine')
  expect(box.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(keep)
  check('---\nready: true\n---\nBody')
})

it('clears an unconfirmed conflict after a peer finishes typing a new property', async () => {
  openNote()
  const field = await type()
  replace('Alice\n', 'Alice\ns\n')
  await screen.findByRole('alert')
  replace('\ns\n', '\nstatus: draft\n')
  await screen.findByDisplayValue('draft')
  expect(screen.queryByRole('alert')).toBeNull()
  field.blur()
  check('---\ntitle: Bob\nstatus: draft\n---\nBody')
})

it('disables restoring a value over a new property with the original name', async () => {
  openNote()
  const field = await type()
  replace('title', 'writer')
  replace('Alice\n', 'Alice\ntitle: Eve\n')
  replace('writer: Alice\n', '')
  field.blur()
  const restore = await screen.findByText('Restore property')
  expect(restore.hasAttribute('disabled')).toBe(true)
  expect(screen.queryByText('Name already used.')).toBeTruthy()
  check('---\ntitle: Eve\n---\nBody')
})

it('allows an immediate resolution when blur stages the same date twice', async () => {
  openNote('---\ndue: 2026-04-20\n---\nBody')
  const field = await type('due', '2026-04-21')
  replace('2026-04-20', '2026-04-23')
  await screen.findByRole('alert')
  const picker = await screen.findByRole('dialog')
  const chosen = [...picker.querySelectorAll('button')].find(day => day.textContent === '25')!
  chosen.focus()
  fireEvent.click(chosen)
  const keep = await screen.findByText('Keep mine')
  field.focus()
  keep.focus()
  fireEvent.click(keep)
  check('---\ndue: 2026-04-25\n---\nBody')
})

it('commits a new property from the portaled calendar on mode switch', async () => {
  const name = await draftOf('Date')
  name.focus()
  fireEvent.change(name, { target: { value: 'due' } })
  const date = screen.getByPlaceholderText('YYYY-MM-DD')
  date.focus()
  fireEvent.input(date, { target: { value: '2026-04-25' } })
  const dialog = await screen.findByRole('dialog')
  dialog.querySelector('button')!.focus()
  expect(finishPropertyEdit(view)).toBe(true)
  check('---\ntitle: Alice\ndue: 2026-04-25\n---\nBody')
})

it.each(['Body', '---\ntitle: Hello\n---\nBody'])('keeps typing tags after creating the first chip in %s', async doc => {
  openNote(doc)
  expect(addProperty(view)).toBe(true)
  const name = await screen.findByLabelText('New property name')
  name.focus()
  fireEvent.change(name, { target: { value: 'tags' } })
  const field = screen.getByPlaceholderText('+ Add')
  field.focus()
  fireEvent.input(field, { target: { value: 'one' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  await screen.findByLabelText('Reorder tags')
  expect(document.activeElement === screen.getByPlaceholderText('+ Add')).toBe(true)
})

it.each(['-\talpha', '-\n    alpha', '- "alpha"\n  -\n    beta'])('appends a block tag without changing %j', async items => {
  const doc = '---\ntags:\n  ' + items + '\n---\nBody'
  openNote(doc)
  const field = await type('Add to tags', 'gamma')
  fireEvent.keyDown(field, { key: 'Enter' })
  check(doc.replace('\n---\nBody', '\n  - gamma\n---\nBody'))
  expect(parse(view.state.doc.toString().split('---')[1]).tags.at(-1)).toBe('gamma')
})

it('offers a way to resolve a name taken in the same turn as blur', async () => {
  openNote()
  const field = await type('Property name', 'author')
  replace('title: Alice', 'title: Alice\nauthor: Bob')
  field.blur()
  expect(finishPropertyEdit(view)).toBe(false)
  await screen.findByText('Name already used.')
  expect(screen.getByText('Keep mine').hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByText('Use latest'))
  expect(finishPropertyEdit(view)).toBe(true)
  check('---\ntitle: Alice\nauthor: Bob\n---\nBody')
})

it('only rechecks an unrelated image when the file index changes', async () => {
  const resolve = vi.fn(() => undefined)
  openNote('---\ntitle: Alice\ncover: a.png\n---\nBody', propertyFiles.of({ resolve }))
  await screen.findByLabelText('cover')
  expect(resolve).toHaveBeenCalledWith('a.png')
  resolve.mockClear()
  const field = await type('title', 'Bob')
  await waitFor(() => expect(field.closest('[data-editing]')).not.toBeNull())
  expect(resolve).not.toHaveBeenCalled()
  view.dispatch({ effects: previewFilesChanged.of() })
  await waitFor(() => expect(resolve).toHaveBeenCalledWith('a.png'))
})

it('closes each reference picker even when focus moves before the picker mounts', async () => {
  const doc = '---\nbrief: a.pdf\ncover: a.png\nsite: https://example.org\n---\nBody'
  openNote(doc)
  const brief = await screen.findByLabelText('brief')
  const cover = screen.getByLabelText('cover')
  const site = screen.getByLabelText('site')
  brief.focus()
  cover.focus()
  await screen.findByRole('dialog', { name: 'Insert image' })
  expect(brief.getAttribute('aria-expanded')).toBe('false')
  site.focus()
  await waitFor(() => expect(cover.getAttribute('aria-expanded')).toBe('false'))
  expect(document.activeElement).toBe(site)
  expect(screen.queryByRole('dialog')).toBeNull()
  check(doc)
})

it.each([
  ['cover', 'a.png', 'new.png', false],
  ['cover', 'a.png', 'new.png', true],
  ['brief', 'a.pdf', 'pic', true],
] as const)('cancels %s without writing the filter on Escape (%s → %s, picker %s)', async (key, value, query, inPicker) => {
  const doc = `---\n${key}: ${value}\ntitle: Alice\n---\nBody`
  openNote(doc)
  const field = await type(key, query)
  const picker = await screen.findByRole('dialog')
  if (inPicker) fireEvent.keyDown(field, { key: 'ArrowDown' })
  expect(picker.contains(document.activeElement)).toBe(inPicker)
  fireEvent.keyDown(document.activeElement!, { key: 'Escape', bubbles: true })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect((screen.getByLabelText(key) as HTMLTextAreaElement).value).toBe(value)
  screen.getByLabelText('title').focus()
  expect(finishPropertyEdit(view)).toBe(true)
  check(doc)
})

it.each(['blur', 'field', 'picker'])('saves a path once when leaving via %s', async destination => {
  const doc = '---\ncover: a.png\ntitle: Alice\n---\nBody'
  openNote(doc)
  const field = await type('cover', 'new.png')
  const picker = await screen.findByRole('dialog', { name: 'Insert image' })
  if (destination === 'picker') {
    picker.focus()
    expect(document.activeElement).toBe(picker)
    check(doc)
  }
  if (destination === 'blur') field.blur()
  else screen.getByLabelText('title').focus()
  await waitFor(() => expect(screen.getByLabelText('cover').getAttribute('aria-expanded')).toBe('false'))
  expect(screen.queryByRole('alert')).toBeNull()
  check(doc.replace('a.png', 'new.png'))
})

it('ignores a delayed preview after tabbing away from a clicked URL', async () => {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  openNote('---\nsite: https://example.org/pending\ntitle: Alice\n---\nBody')
  const site = await screen.findByLabelText('site')
  vi.useFakeTimers()
  try {
    fireEvent.pointerOver(site)
    fireEvent.pointerMove(site)
    site.focus()
    screen.getByLabelText('title').focus()
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(request).not.toHaveBeenCalled()
    expect(document.querySelector('[data-preview-state]')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it('keeps the selected path when closing a picker during a conflict', async () => {
  openNote('---\ncover: a.png\n---\nBody', propertyFiles.of({
    resolve: () => undefined,
    list: () => [{
      kind: 'file', id: 'chosen', label: 'chosen.png', path: 'images/chosen.png',
      url: '/chosen.png', contentType: 'image/png',
    }],
  }))
  const field = await type('cover', 'chosen.png')
  const item = await screen.findByTitle('images/chosen.png')
  replace('a.png', 'peer.png')
  await screen.findByRole('alert')
  fireEvent.click(item)
  await screen.findByText('Keep mine')
  expect(screen.queryByTitle('images/chosen.png')).toBeNull()
  field.blur()
  fireEvent.click(screen.getByText('Keep mine'))
  check('---\ncover: images/chosen.png\n---\nBody')
})
