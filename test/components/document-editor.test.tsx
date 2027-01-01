// @vitest-environment jsdom
import '../fixtures/editor'
import { EditorView, runScopeHandlers } from '@codemirror/view'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { propertyFiles } from '@/lib/editor/property-files'
import { addProperty, finishPropertyEdit } from '@/lib/editor/properties'
import { toast } from 'sonner'
import { createRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentEditor, type EditorSession } from '@/features/workspace/editor/document-editor'

afterEach(cleanup)

function setup(writable: boolean, visual = false, initial = 'Draft', documentKey?: string) {
  const view = createRef<EditorView>()
  const disconnect = vi.fn()
  const onEdit = vi.fn()
  const onScrollChange = vi.fn()
  let session: EditorSession
  const connect = vi.fn((editor: EditorSession) => {
    session = editor
    editor.open(initial, { mode: writable ? 'live' : 'snapshot' })
    return disconnect
  })
  const component = (editable: boolean, busy = false, markdown = true, preview = visual) => (
    <DocumentEditor
      documentKey={documentKey}
      view={view}
      connect={connect}
      editable={editable}
      busy={busy}
      markdown={markdown}
      visual={preview}
      preferences={{ slashCommandsEnabled: false, formattingToolbarEnabled: true, editorTextSize: 'base' }}
      onEdit={onEdit}
      onScrollChange={onScrollChange}
    />
  )
  const { rerender, unmount } = render(component(true))
  return {
    view, connect, disconnect, unmount, onEdit,
    session: () => session,
    configure: (...args: Parameters<typeof component>) => rerender(component(...args)),
  }
}

it.each([false, true])('keeps math edits local through mode switches and reconnects (peer changed formula: %s)', async changed => {
  const { view, configure, session, onEdit } = setup(true, true, 'See $x$.', 'workspace:note')
  const field = () => screen.findByLabelText<HTMLInputElement>('LaTeX')
  fireEvent.click(view.current!.dom.querySelector('.cm-rendered-InlineMath')!)
  fireEvent.change(await field(), { target: { value: 'x+y' } })
  expect(onEdit.mock.calls.at(-1)?.[1]).toBe(true)
  configure(true, false, true, false)
  await waitFor(() => expect(screen.queryByLabelText('LaTeX')).toBeNull())
  expect(view.current!.state.sliceDoc()).toBe('See $x$.')
  configure(true, false, true, true)
  expect((await field()).value).toBe('x+y')
  act(() => { session().open('Cached', { mode: 'snapshot' }) })
  await waitFor(() => expect(screen.queryByLabelText('LaTeX')).toBeNull())
  const doc = 'New line\r\nSee ' + (changed ? '$z$.' : '$x$.')
  act(() => { session().open(doc, { mode: 'live' }) })
  expect((await field()).value).toBe('x+y')
  expect(view.current!.state.sliceDoc()).toBe(doc)
  const done = screen.getByText<HTMLButtonElement>('Done', { selector: '.cm-math-editor button' })
  expect(done.disabled).toBe(changed)
  fireEvent.click(changed ? screen.getByText('Cancel', { selector: '.cm-math-editor button' }) : done)
  await waitFor(() => expect(screen.queryByLabelText('LaTeX')).toBeNull())
  expect(view.current!.state.sliceDoc()).toBe(changed ? doc : doc.replace('x', 'x+y'))
  expect(onEdit.mock.calls.at(-1)?.[1]).toBe(false)
})

it('publishes footnote edits as normal document text and never replays a draft on reconnect', () => {
  const doc = 'See[^a].\n\n[^a]: Original'
  const { view, session, onEdit } = setup(true, true, doc, 'workspace:note')
  const editor = view.current!
  fireEvent.click(editor.dom.querySelector('.cm-footnote')!)
  expect(onEdit).not.toHaveBeenCalled()
  expect(editor.state.selection.main.head).toBe(doc.indexOf('Original'))
  act(() => editor.dispatch(editor.state.replaceSelection('My '), { userEvent: 'input.type' }))
  expect(onEdit).toHaveBeenLastCalledWith(editor.state.doc, false)
  expect(editor.state.sliceDoc()).toBe(doc.replace('Original', 'My Original'))
  act(() => { session().open('Cached', { mode: 'snapshot' }) })
  const latest = 'New line\r\n' + doc.replace('Original', 'My Original with peer edits')
  act(() => { session().open(latest, { mode: 'live' }) })
  expect(editor.state.sliceDoc()).toBe(latest)
  expect(screen.queryByRole('textbox', { name: 'Footnote text' })).toBeNull()
  expect(onEdit).toHaveBeenCalledTimes(1)
})

it('enables property controls when the live document replaces a matching snapshot', async () => {
  const doc = '---\ntags: [one, two]\nready: true\n---\nBody'
  const { view, session, configure } = setup(false, true, doc)
  const controls = () => view.current!.dom.querySelectorAll('.cm-property-grip:enabled, .cm-property-value > span button:enabled')
  // CodeMirror may finish parsing the initial snapshot after the first render.
  await waitFor(() => expect(view.current!.dom.querySelectorAll('.cm-property-grip:disabled, .cm-property-value > span button:disabled')).toHaveLength(4))
  expect(controls()).toHaveLength(0)
  act(() => { session().open(doc, { mode: 'live' }) })
  expect(controls()).toHaveLength(4)
  configure(true, true)
  expect(controls()).toHaveLength(0)
  configure(true)
  expect(controls()).toHaveLength(4)
  act(() => session().lock())
  expect(controls()).toHaveLength(0)
})

it('requires both a writable binding and permission before allowing edits', () => {
  const { view, session, configure, connect, disconnect, unmount } = setup(false)
  const snapshot = view.current!
  const writable = () => !view.current!.state.readOnly && view.current!.state.facet(EditorView.editable)
  expect(writable()).toBe(false)
  configure(false)
  configure(true)
  expect(writable()).toBe(false)
  configure(false)
  act(() => snapshot.dispatch({ selection: { anchor: 2, head: 4 } }))
  act(() => { session().open('Shared', { mode: 'live' }) })
  expect(view.current === snapshot).toBe(true)
  expect(snapshot.state.doc.toString()).toBe('Shared')
  expect(snapshot.state.selection.main).toMatchObject({ anchor: 2, head: 4 })
  expect(writable()).toBe(false)
  configure(true)
  expect(writable()).toBe(true)
  act(() => session().lock())
  configure(false)
  configure(true)
  expect(writable()).toBe(false)
  expect(connect).toHaveBeenCalledOnce()
  unmount()
  expect(snapshot.dom.isConnected).toBe(false)
  expect(view.current).toBeNull()
  expect(disconnect).toHaveBeenCalledOnce()
})

it('keeps the same view, text and undo history through a local write', () => {
  const { view, configure, onEdit, connect } = setup(true)
  const editor = view.current!
  act(() => editor.dispatch({ changes: { from: 5, insert: ' changed' } }))
  expect(onEdit.mock.calls.at(-1)?.[0].toString()).toBe('Draft changed')
  configure(true, true)
  expect(editor.state.readOnly).toBe(true)
  expect(editor.state.facet(EditorView.editable)).toBe(true)
  configure(true, false)
  expect(editor.state.readOnly).toBe(false)
  expect(view.current).toBe(editor)
  expect(editor.state.doc.toString()).toBe('Draft changed')
  act(() => {
    const undo = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true })
    expect(runScopeHandlers(editor, undo, 'editor')).toBe(true)
  })
  expect(editor.state.doc.toString()).toBe('Draft')
  expect(connect).toHaveBeenCalledOnce()
})

it('retains a draft during the local file picker lock and applies the path after unlock', async () => {
  const { view, session, configure } = setup(true, true, 'Body')
  let finish!: (path: string) => void
  const pick = vi.fn(() => new Promise<string>(resolve => { finish = resolve }))
  act(() => {
    session().open('Body', { mode: 'live', extensions: propertyFiles.of({ pick, resolve: () => undefined }) })
    addProperty(view.current!)
  })
  fireEvent.change(await screen.findByLabelText('New property name'), { target: { value: 'cover' } })
  fireEvent.keyDown(screen.getByLabelText('Type of new property, Text'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Image' }))
  fireEvent.click(await screen.findByLabelText('New property value'))
  expect(pick).toHaveBeenCalledWith(true)
  configure(true, true)
  await act(async () => finish('slides/first image.jpg'))
  expect(view.current!.state.doc.toString()).toBe('Body')
  configure(true)
  await screen.findByLabelText('Type of cover, Image')
  expect(view.current!.state.doc.toString()).toBe('---\ncover: slides/first image.jpg\n---\nBody')
})

it('keeps the list input intact when a new property has no valid name', async () => {
  const { view } = setup(true, true, 'Body')
  act(() => { addProperty(view.current!) })
  fireEvent.keyDown(await screen.findByLabelText('Type of new property, Text'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'List' }))
  const field = await screen.findByLabelText('New property value') as HTMLInputElement
  fireEvent.change(field, { target: { value: 'first' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(field.value).toBe('first')
  expect(view.current!.state.doc.toString()).toBe('Body')
  fireEvent.change(screen.getByLabelText('New property name'), { target: { value: 'items' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(view.current!.state.doc.toString()).toContain('items: ["first"]')
})

it('commits the typed file path if a native picker is cancelled during a write lock', async () => {
  const doc = '---\nbrief: old.pdf\n---\nBody'
  const { view, session, configure } = setup(true, true, doc)
  let finish!: () => void
  const pick = () => new Promise<undefined>(resolve => { finish = () => resolve(undefined) })
  act(() => {
    session().open(doc, { mode: 'live', extensions: propertyFiles.of({ pick, resolve: () => undefined }) })
  })
  const field = await screen.findByLabelText('brief')
  fireEvent.change(field, { target: { value: 'Makefile' } })
  fireEvent.click(screen.getByLabelText('brief'))
  fireEvent.blur(field)
  configure(true, true)
  await act(async () => finish())
  expect(view.current!.state.doc.toString()).toBe(doc)
  configure(true)
  await screen.findByDisplayValue('./Makefile')
  expect(view.current!.state.doc.toString()).toBe(doc.replace('old.pdf', './Makefile'))
})

it('reports a file selection that would overwrite a newer property value', async () => {
  const doc = '---\nbrief: old.pdf\n---\nBody'
  const { view, session } = setup(true, true, doc)
  let finish!: () => void
  const pick = () => new Promise<string>(resolve => { finish = () => resolve('picked.pdf') })
  const error = vi.spyOn(toast, 'error').mockReturnValue('conflict')
  try {
    act(() => session().open(doc, { mode: 'live', extensions: propertyFiles.of({ pick, resolve: () => undefined }) }))
    fireEvent.click(await screen.findByLabelText('brief'))
    const from = doc.indexOf('old')
    act(() => view.current!.dispatch({ changes: { from, to: from + 3, insert: 'new' } }))
    await screen.findByDisplayValue('new.pdf')
    await act(async () => finish())
    expect(error).toHaveBeenCalledWith('The property changed. Choose the file again.')
    expect(view.current!.state.doc.toString()).toBe(doc.replace('old.pdf', 'new.pdf'))
  } finally {
    error.mockRestore()
  }
})

it('resumes a new property only after the editor regains write access', async () => {
  const doc = '---\ntitle: One\n---\nBody'
  const { session, view } = setup(true, true, doc, 'workspace:one:note')
  fireEvent.click(await screen.findByLabelText('Add property'))
  const name = await screen.findByLabelText('New property name')
  fireEvent.input(name, { target: { value: 'status' } })
  act(() => session().lock())
  act(() => { session().open(doc, { mode: 'snapshot' }) })
  expect(view.current!.state.readOnly).toBe(true)
  expect(screen.queryByDisplayValue('status')).toBeNull()
  act(() => { session().open(doc, { mode: 'live' }) })
  await screen.findByDisplayValue('status')
  expect(view.current!.state.doc.toString()).toBe(doc)
})

it.each([false, true])('recovers property input after a read-only snapshot (access recheck: %s)', async recheck => {
  const original = '---\ntitle: Alice\n---\nBody'
  const { session, view } = setup(true, true, original, 'workspace:one:note')
  const field = await screen.findByLabelText('title')
  field.focus()
  fireEvent.input(field, { target: { value: 'Unfinished' } })
  if (recheck) act(() => session().lock())
  act(() => { session().open(original, { mode: 'snapshot' }) })
  act(() => { session().open(original.replace('Alice', 'Peer'), { mode: 'live' }) })
  const retained = await screen.findByDisplayValue('Unfinished')
  expect((await screen.findByRole('alert')).textContent).toContain('Peer')
  fireEvent.blur(retained)
  fireEvent.click(await screen.findByText('Keep mine'))
  expect(view.current!.state.doc.line(2).text).toBe('title: Unfinished')
})

it('offers a discard action when a property loses edit access before blur', async () => {
  const doc = '---\ntitle: Alice\n---\nBody'
  const { view, configure } = setup(true, true, doc)
  const field = await screen.findByLabelText('title')
  field.focus()
  fireEvent.input(field, { target: { value: 'Unsent edit' } })
  configure(false)
  expect(finishPropertyEdit(view.current!)).toBe(false)
  fireEvent.click(await screen.findByText('Discard edit'))
  expect(finishPropertyEdit(view.current!)).toBe(true)
  await screen.findByDisplayValue('Alice')
  expect(view.current!.state.doc.toString()).toBe(doc)
})

it.each([false, true])('does not revive a discarded edit when reconnecting (intermediate snapshot: %s)', async snapshot => {
  const doc = '---\ntitle: One\n---\nBody'
  const { view, session } = setup(true, true, doc, 'workspace:one:note')
  const field = await screen.findByLabelText('title')
  field.focus()
  fireEvent.input(field, { target: { value: 'Discarded' } })
  act(() => session().lock())
  fireEvent.click(await screen.findByText('Discard edit'))
  await screen.findByDisplayValue('One')
  if (snapshot) act(() => { session().open(doc, { mode: 'snapshot' }) })
  act(() => { session().open(doc.replace('One', 'Two'), { mode: 'live' }) })
  await screen.findByLabelText('title')
  expect(screen.queryByDisplayValue('Discarded')).toBeNull()
  expect(finishPropertyEdit(view.current!)).toBe(true)
  expect(screen.getByDisplayValue('Two')).toBeTruthy()
})

it('keeps an unfinished new property across a real Markdown mode switch', async () => {
  const { view, configure } = setup(true, true, 'Body')
  act(() => { addProperty(view.current!) })
  const name = await screen.findByLabelText('New property name')
  fireEvent.input(name, { target: { value: 'status' } })
  const value = screen.getByLabelText('New property value')
  value.focus()
  fireEvent.input(value, { target: { value: 'draft' } })
  name.focus()
  expect(finishPropertyEdit(view.current!)).toBe(true)
  configure(true, false, true, false)
  await waitFor(() => expect(screen.queryByLabelText('New property name')).toBeNull())
  configure(true)
  await screen.findByDisplayValue('status')
  expect(screen.getByDisplayValue('draft')).toBe(screen.getByLabelText('New property value'))
  expect(view.current!.state.doc.toString()).toBe('Body')
})

it('tracks uncommitted typing and returns focus to an interrupted edit after a disk lock', async () => {
  const { view, configure, onEdit } = setup(true, true, '---\ntitle: One\n---\nBody')
  const field = await screen.findByLabelText('title')
  field.focus()
  fireEvent.input(field, { target: { value: 'Unsent' } })
  expect(onEdit.mock.calls.at(-1)?.[1]).toBe(true)
  configure(true, true)
  await waitFor(() => expect(field.hasAttribute('disabled')).toBe(true))
  act(() => view.current!.focus())
  expect(document.activeElement).not.toBe(field)
  configure(true)
  expect(finishPropertyEdit(view.current!)).toBe(false)
  await waitFor(() => expect(document.activeElement).toBe(field))
  field.blur()
  await waitFor(() => expect(view.current!.state.doc.line(2).text).toContain('Unsent'))
  expect(onEdit.mock.calls.at(-1)?.[1]).toBe(false)
})
