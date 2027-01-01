// @vitest-environment jsdom
import '../fixtures/editor'
import { Compartment, Text } from '@codemirror/state'
import { loadHints, saveHints } from '@/lib/editor/property-hints'
import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { toast } from 'sonner'
import { EditorView } from '@codemirror/view'
import { markdownEditor } from '@/features/workspace/editor/setup'
import { livePreview } from '@/lib/editor/live-preview'
import { insertMathBlock } from '@/lib/editor/math'
import { insertFootnote } from '@/lib/editor/footnotes'
import { openFileSelect } from '@/lib/editor/inline-actions'
import { attachmentTools, insertLocal, localMarkdown, localPath } from '@/features/workspace/local/attachments'
import { connectFiles, type Entry } from '@/features/workspace/local/files'
import { useLocalFiles } from '@/features/workspace/local/use-local-files'

const folder: Entry = { id: 'root', root: 'root', name: 'Notes', folder: true }
const entry: Entry = { id: 'child', root: 'root', name: 'Draft.md', folder: false }
const saved = { entry, parents: [folder], version: 'first' }
const draft = Text.of(['# New note', '', 'Unsaved'])

async function setup() {
  const post = vi.fn(async (input: Record<string, string>): Promise<unknown> => {
    switch (input.action) {
      case 'list': return [folder]
      case 'dirty': return true
      case 'saveNew': return saved
      case 'save': return { entry, version: 'next' }
      case 'read': return { error: 'missing' }
      default: throw Error('Unexpected ' + input.action)
    }
  })
  const disk = connectFiles({ postMessage: post })
  const { result } = renderHook(() => useLocalFiles(disk))
  await waitFor(() => expect(result.current.roots).toEqual([folder]))
  const local = () => result.current
  const choose = async (action: 'save' | 'cancel' | 'discard') => {
    await waitFor(() => expect(local().prompt).toBeTruthy())
    await act(async () => { local().prompt!.answer(action) })
    await waitFor(() => expect(local().busy).toBe(false))
  }
  return { local, post, choose }
}

describe('local documents', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('moves empty property type hints only after a successful local rename', async () => {
    const { local, post } = await setup()
    const previous = 'local:/Notes/Draft.md'
    const next = 'local:/Notes/Published.md'
    const moved = { ...entry, name: 'Published.md', id: 'published' }
    let cancelled = true
    post.mockImplementation(async ({ action, id }) => {
      if (action === 'path') return id === entry.id ? '/Notes/Draft.md' : '/Notes/Published.md'
      if (action === 'relocate') return cancelled ? null : { entry: moved, parents: [folder] }
      if (action === 'list') return [folder]
      throw Error('Unexpected ' + action)
    })
    saveHints(previous, new Map([['due', 'date']]))
    try {
      await act(() => local().relocate(entry))
      expect(loadHints(previous).get('due')).toBe('date')
      expect(loadHints(next).size).toBe(0)
      cancelled = false
      await act(() => local().relocate(entry))
      expect(loadHints(next).get('due')).toBe('date')
      expect(loadHints(previous).size).toBe(0)
    } finally {
      saveHints(previous, new Map())
      saveHints(next, new Map())
    }
  })

  it('updates the quit warning in order without waiting on unrelated disk reads', async () => {
    let finishRead!: () => void
    let finishWarning!: () => void
    const read = new Promise<void>(resolve => { finishRead = resolve })
    const warning = new Promise<void>(resolve => { finishWarning = resolve })
    const seen: string[] = []
    const disk = connectFiles({
      async postMessage({ action, value }) {
        if (action === 'list') return read
        seen.push(value)
        if (value === 'true') await warning
        return true
      },
    })
    const pending = [disk.list(), disk.dirty(true), disk.dirty(false)]
    try {
      await Promise.resolve()
      expect(seen).toEqual(['true'])
      finishWarning()
      await Promise.all(pending.slice(1))
      expect(seen).toEqual(['true', 'false'])
    } finally {
      finishRead()
      finishWarning()
      await Promise.all(pending)
    }
  })

  it('sends the active version with a workspace copy and accepts the latest bytes for other entries', async () => {
    const postMessage = vi.fn().mockResolvedValue({})
    const disk = connectFiles({ postMessage })
    await disk.copy('a', 'user', 'server', 'space', null, 'opened')
    await disk.copy('b', 'user', 'server', 'space', null)
    expect(postMessage.mock.calls[0][0]).toMatchObject({ action: 'copy', id: 'a', version: 'opened' })
    expect(postMessage.mock.calls[1][0]).not.toHaveProperty('version')
  })

  it('encodes relative Markdown references and ignores external or malformed URLs', () => {
    const path = '../Art/[one] (#1)%.PNG'
    expect(localMarkdown(path)).toBe('![\\[one\\] (#1)%.PNG](../Art/%5Bone%5D%20%28%231%29%25.PNG)')
    expect(localPath('../Art/%5Bone%5D%20%28%231%29%25.PNG')).toBe(path)
    expect(localMarkdown('notes.pdf')).toBe('[notes.pdf](notes.pdf)')
    for (const href of ['https://example.org/x.png', 'file:///a.png', '/a.png', '%2Fa.png', 'bad%']) {
      expect(localPath(href)).toBeUndefined()
    }
  })

  it.each([
    ['report.pdf', true], ['report.pdf', false], ['photo.png', true], ['photo.png', false],
  ] as const)('checks availability of %s without loading bytes (%s)', async (path, available) => {
    const postMessage = vi.fn(async () => available)
    const open = vi.fn()
    const view = new EditorView({
      doc: `---\nbrief: ${path}\n---\nBody`,
      parent: document.body,
      extensions: [markdownEditor, livePreview(), attachmentTools(connectFiles({ postMessage }), entry.id, vi.fn(), open)],
    })
    try {
      await waitFor(() => expect(postMessage).toHaveBeenCalledOnce())
      if (available) {
        const field = view.dom.querySelector('textarea')!
        expect(view.dom.querySelector('[role=status]')).toBeNull()
        fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
        expect(open).toHaveBeenCalledWith(path)
      } else {
        await waitFor(() => expect(view.dom.querySelector('[role=status]')?.textContent).toBe(path.endsWith('.png') ? 'Image not found' : 'File not found'))
      }
      expect(postMessage.mock.calls).toEqual([[{ action: 'referenceAvailable', id: entry.id, path }]])
    } finally {
      view.destroy()
    }
  })

  it('resolves local wiki image paths through the same disk adapter as Markdown', async () => {
    const postMessage = vi.fn(async () => { throw new Error('missing') })
    const view = new EditorView({
      doc: '![[../a b.png#center|Photo]]',
      parent: document.body,
      extensions: [markdownEditor, livePreview(), attachmentTools(connectFiles({ postMessage }), entry.id, vi.fn(), vi.fn())],
    })
    try {
      await waitFor(() => expect(postMessage).toHaveBeenCalledWith({ action: 'reference', id: entry.id, path: '../a b.png' }))
      await waitFor(() => expect(view.dom.querySelector('.cm-image-fallback')).toBeTruthy())
    } finally {
      view.destroy()
    }
  })

  it('refreshes missing and replaced local images without reloading on ordinary edits', async () => {
    const postMessage = vi.fn().mockRejectedValueOnce(new Error('missing')).mockResolvedValue({ bytes: btoa('pixels') })
    const disk = connectFiles({ postMessage })
    const slot = new Compartment()
    const tools = (revision: number) => [livePreview(), attachmentTools(disk, entry.id, vi.fn(), vi.fn(), revision)]
    const create = vi.fn().mockReturnValueOnce('blob:one').mockReturnValueOnce('blob:two')
    const release = vi.fn()
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = create
      static revokeObjectURL = release
    })
    const view = new EditorView({
      doc: '![Photo](photo.png)', parent: document.body, extensions: [markdownEditor, slot.of(tools(0))],
    })
    const src = () => view.dom.querySelector('.cm-preview-image')?.getAttribute('src')
    try {
      await waitFor(() => expect(view.dom.querySelector('.cm-image-fallback')).toBeTruthy())
      view.dispatch({ effects: slot.reconfigure(tools(1)) })
      await waitFor(() => expect(src()).toBe('blob:one'))
      view.dispatch({ changes: { from: 2, to: 7, insert: 'New alt' } })
      view.dispatch({ effects: slot.reconfigure(tools(1)) })
      expect(postMessage).toHaveBeenCalledTimes(2)
      view.dispatch({ effects: slot.reconfigure(tools(2)) })
      await waitFor(() => expect(src()).toBe('blob:two'))
      expect(release).toHaveBeenCalledWith('blob:one')
      expect(view.state.sliceDoc()).toBe('![New alt](photo.png)')
    } finally {
      view.destroy()
    }
    expect(release).toHaveBeenCalledWith('blob:two')
  })

  it('maps a dropped attachment past a property edit before handing off to the disk', async () => {
    const { local, post } = await setup()
    const doc = '---\ntitle: One\n---\nBody to keep'
    post.mockResolvedValueOnce({ bytes: btoa(doc), version: 'first' })
    await act(() => local().select(entry, [folder]))
    const view = new EditorView({ doc, parent: document.body, extensions: [markdownEditor, livePreview()] })
    local().editor.current = view
    try {
      const field = await screen.findByLabelText('title')
      field.focus()
      fireEvent.input(field, { target: { value: 'Changed title' } })
      post.mockResolvedValueOnce('token').mockResolvedValueOnce(['thing.pdf'])
      act(() => { insertLocal(view, local().attach, 'drop', doc.indexOf('to keep')) })
      await waitFor(() => expect(local().busy).toBe(false))
      expect(view.state.sliceDoc()).toBe('---\ntitle: Changed title\n---\nBody [thing.pdf](thing.pdf)to keep')
    } finally {
      view.destroy()
    }
  })

  it('routes picker effects locally and releases image URLs after edits reuse the widget', async () => {
    const postMessage = vi.fn(async () => ({ bytes: btoa('pixels') }))
    const attach = vi.fn(async () => {})
    const open = vi.fn()
    const createObjectURL = vi.fn(() => 'blob:local')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = createObjectURL
      static revokeObjectURL = revokeObjectURL
    })
    const view = new EditorView({
      doc: '![photo](../a%20b.png)\n[report](file.pdf)',
      parent: document.body,
      extensions: [markdownEditor, livePreview(), attachmentTools(connectFiles({ postMessage }), entry.id, attach, open)],
    })
    try {
      await waitFor(() => expect(view.dom.querySelector('.cm-preview-image')?.getAttribute('src')).toBe('blob:local'))
      expect(postMessage).toHaveBeenCalledWith({ action: 'reference', id: entry.id, path: '../a b.png' })
      view.dispatch({ changes: { from: 2, to: 7, insert: 'edited' } })
      expect(createObjectURL).toHaveBeenCalledOnce()
      expect(revokeObjectURL).not.toHaveBeenCalled()
      view.dispatch({ effects: openFileSelect.of({ mode: 'image', position: 0 }) })
      expect(attach).toHaveBeenCalledWith('image', expect.any(Function))
      vi.spyOn(view, 'posAtCoords').mockReturnValue(view.state.doc.length - 5)
      view.contentDOM.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, ctrlKey: true }))
      expect(open).toHaveBeenCalledWith('file.pdf')
    } finally {
      view.destroy()
    }
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:local')
  })

  it('waits for first save and never creates a pasted image after cancellation', async () => {
    const { local, post } = await setup()
    await act(() => local().newNote())
    const image = new File(['abc'], 'clipboard.png', { type: 'image/png' })
    const insert = vi.fn()
    post.mockResolvedValueOnce(null)
    await act(() => local().attach(image, insert))
    expect(post.mock.calls.map(([m]) => m.action)).toEqual(['list', 'saveNew'])
    expect(insert).not.toHaveBeenCalled()
    post.mockResolvedValueOnce(saved).mockResolvedValueOnce([folder]).mockResolvedValueOnce('image-1.png')
    await act(() => local().attach(image, insert))
    expect(post).toHaveBeenLastCalledWith({ action: 'paste', id: entry.id, mime: 'image/png', bytes: 'YWJj' })
    expect(insert).toHaveBeenCalledWith(['image-1.png'])
    post.mockResolvedValueOnce(null)
    await act(() => local().attach('image', insert))
    expect(post).toHaveBeenLastCalledWith({ action: 'attach', id: entry.id, mode: 'image' })
    expect(insert).toHaveBeenCalledOnce()
  })

  it('claims dropped paths before the first save and inserts only after success', async () => {
    const { local, post } = await setup()
    await act(() => local().newNote())
    const insert = vi.fn()
    post.mockResolvedValueOnce('token').mockResolvedValueOnce(saved)
      .mockResolvedValueOnce([folder]).mockResolvedValueOnce(['../a.png', 'file.pdf'])
    await act(() => local().attach('drop', insert))
    expect(post.mock.calls.map(([m]) => m.action)).toEqual(['list', 'stageDrop', 'saveNew', 'list', 'attach'])
    expect(post).toHaveBeenLastCalledWith({ action: 'attach', id: entry.id, mode: 'all', token: 'token' })
    expect(insert).toHaveBeenCalledWith(['../a.png', 'file.pdf'])
  })

  it('only changes file dates on successful writes and takes the destination dates on Save as', async () => {
    const { local, post } = await setup()
    await act(() => local().newNote())
    await act(() => local().edit(draft))
    expect(local().active?.updatedAt).toBeUndefined()
    post.mockResolvedValueOnce({ ...saved, dates: { createdAt: 0, updatedAt: 1000 } })
    await act(() => local().save('save'))
    const first = { createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:01.000Z' }
    expect(local().active).toMatchObject(first)
    await act(() => local().edit(Text.of(['More'])))
    post.mockResolvedValueOnce({ error: 'changed' })
    await act(() => local().save('save'))
    expect(local().active).toMatchObject(first)
    post.mockResolvedValueOnce({ ...saved, dates: { createdAt: 0, updatedAt: 2000 } })
    await act(() => local().save('save'))
    expect(local().active).toMatchObject({ ...first, updatedAt: '1970-01-01T00:00:02.000Z' })
    post.mockResolvedValueOnce({ ...saved, entry: { ...entry, id: 'copy' }, dates: { createdAt: null, updatedAt: 3000 } })
    await act(() => local().save('saveAs'))
    expect(local().active?.createdAt).toBeUndefined()
    expect(local().active?.updatedAt).toBe('1970-01-01T00:00:03.000Z')
  })

  it('opens a valid file and identifies the skipped file in a mixed Open With batch', async () => {
    const { local, post } = await setup()
    const warn = vi.spyOn(toast, 'warning')
    post.mockResolvedValueOnce({ entries: [entry], skipped: ['Gone.md'] })
      .mockResolvedValueOnce([entry])
      .mockResolvedValueOnce({ bytes: btoa('# First'), version: 'first' })
    act(() => local().pick('openWith'))
    await waitFor(() => expect(local().active?.entry).toEqual(entry))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Gone.md'))
    warn.mockRestore()
  })

  it('keeps all mixed picker results and opens the first file even when a folder comes first', async () => {
    const { local, post } = await setup()
    const file = { id: 'file', root: 'file', name: 'Project.md', folder: false }
    const selected = [folder, file]
    post.mockResolvedValueOnce(selected)
      .mockResolvedValueOnce(selected)
      .mockResolvedValueOnce({ bytes: btoa('# Project'), version: 'first' })
    act(() => local().pick('file'))
    await waitFor(() => expect(local().active?.entry).toEqual(file))
    expect(local().selection).toEqual({ entry: file, parents: [] })
    expect(local().roots).toEqual(selected)
  })

  it('refreshes a changed file without reopening identical content or discarding unsaved edits', async () => {
    const { local, post } = await setup()
    post.mockResolvedValueOnce({ bytes: btoa('First'), version: 'first' })
    await act(() => local().select(entry, [folder]))
    const opened = local().opened
    post.mockResolvedValueOnce([folder]).mockResolvedValueOnce({ bytes: btoa('First'), version: 'first' })
    await act(() => local().refresh())
    expect(local().opened).toBe(opened)
    post.mockResolvedValueOnce([folder]).mockResolvedValueOnce({ bytes: btoa('Second'), version: 'second' })
    await act(() => local().refresh())
    expect(local().active?.text?.toString()).toBe('Second')
    expect(local().opened).toBe(opened + 1)
    await act(() => local().edit(draft))
    await act(() => local().refresh())
    expect(local().opened).toBe(opened + 1)
    expect(local().dirty).toBe(true)
    await act(() => local().save('save'))
    expect(post).toHaveBeenCalledWith({ action: 'save', id: entry.id, version: 'second', text: draft.toString() })
  })

  it('does not overwrite edits made while another file is loading', async () => {
    const { local, post } = await setup()
    await act(() => local().newNote())
    const opened = local().opened
    let finish!: (data: unknown) => void
    post.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    act(() => { void local().select(entry, [folder]) })
    await waitFor(() => expect(local().opening).toEqual(entry))
    await act(() => local().edit(draft))
    await act(async () => finish({ bytes: btoa('Disk'), version: 'first' }))
    await waitFor(() => expect(local().busy).toBe(false))
    expect(local().opened).toBe(opened)
    expect(local().dirty).toBe(true)
  })

  it('starts in memory, proposes the invoking folder once and preserves the editor across Save', async () => {
    const { local, post } = await setup()
    await act(() => local().newNote(folder))
    const opened = local().opened
    expect(local().active).toMatchObject({ markdown: true, text: Text.empty })
    expect(local().active?.entry).toBeUndefined()
    expect(post.mock.calls.map(([m]) => m.action)).toEqual(['list'])
    await act(() => local().edit(draft))
    await act(() => local().save('save'))
    expect(post).toHaveBeenCalledWith({ action: 'saveNew', parent: folder.id, name: 'New note.md', text: draft.toString() })
    expect(local().active).toMatchObject({ entry, version: 'first', text: draft })
    expect(local().selection).toEqual({ entry, parents: [folder] })
    expect(local().dirty).toBe(false)
    await act(() => local().edit(Text.of(['Updated'])))
    await act(() => local().save('save'))
    expect(post).toHaveBeenCalledWith({ action: 'save', id: entry.id, version: 'first', text: 'Updated' })
    expect(local().opened).toBe(opened)
    expect(local().active).toMatchObject({ version: 'next' })
  })

  it('keeps the draft on cancel, failed save and failed replacement, including when leaving the app', async () => {
    const { local, post, choose } = await setup()
    await act(() => local().newNote())
    await act(() => local().edit(draft))
    const opened = local().opened
    const navigate = vi.fn(async () => {})
    act(() => { void local().leave(navigate) })
    await choose('cancel')
    post.mockResolvedValueOnce(null)
    act(() => { void local().leave(navigate) })
    await choose('save')
    post.mockResolvedValueOnce({ error: 'permission' })
    act(() => { void local().leave(navigate) })
    await choose('save')
    act(() => { void local().select(entry, [folder]) })
    await choose('discard')
    expect(navigate).not.toHaveBeenCalled()
    expect(local().opened).toBe(opened)
    expect(local().dirty).toBe(true)
    act(() => { void local().leave(navigate) })
    await choose('save')
    expect(navigate).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledWith({ action: 'saveNew', name: 'New note.md', text: draft.toString() })
    expect(local().dirty).toBe(false)
  })

  it('saves a local footnote directly while the caret is in the definition', async () => {
    const { local, post } = await setup()
    await act(() => local().newNote())
    const view = new EditorView({ doc: draft, parent: document.body, extensions: [markdownEditor, livePreview()] })
    local().editor.current = view
    try {
      insertFootnote(view, draft.length)
      view.dispatch(view.state.replaceSelection('Explanation'), { userEvent: 'input.type' })
      await act(() => local().edit(view.state.doc))
      await act(() => local().save('save'))
      expect(post).toHaveBeenCalledWith({
        action: 'saveNew', name: 'New note.md', text: draft.toString() + '[^1]\n\n[^1]: Explanation',
      })
      expect(local().dirty).toBe(false)
    } finally {
      view.destroy()
    }
  })

  it('keeps a local math draft when Save is chosen before insertion', async () => {
    const { local, post, choose } = await setup()
    await act(() => local().newNote())
    const view = new EditorView({ doc: draft, parent: document.body, extensions: [markdownEditor, livePreview()] })
    local().editor.current = view
    const leave = vi.fn(async () => {})
    try {
      view.dispatch({ effects: insertMathBlock(draft.length) })
      const field = await screen.findByLabelText<HTMLTextAreaElement>('LaTeX')
      fireEvent.input(field, { target: { value: 'Unsaved math' } })
      await act(() => local().edit(draft, true))
      act(() => { void local().leave(leave) })
      await choose('save')
      expect(local().dirty).toBe(true)
      expect(post.mock.calls.some(([message]) => message.action === 'saveNew')).toBe(false)
      expect(leave).not.toHaveBeenCalled()
      expect(field.value).toBe('Unsaved math')
    } finally {
      view.destroy()
    }
  })

  it('uses the latest text for the first save, then keeps the chosen name', async () => {
    const { local, post } = await setup()
    await act(() => local().newNote())
    await act(() => local().edit(draft))
    post.mockResolvedValueOnce(null)
    await act(() => local().save('save'))
    expect(post).toHaveBeenLastCalledWith({ action: 'saveNew', name: 'New note.md', text: draft.toString() })
    await act(() => local().edit(Text.of(['# Updated title'])))
    await act(() => local().save('saveAs'))
    expect(post).toHaveBeenCalledWith({ action: 'saveNew', name: 'Updated title.md', text: '# Updated title' })
    expect(local().active?.entry?.name).toBe('Draft.md')
    await act(() => local().edit(Text.of(['# Changed again'])))
    await act(() => local().save('save'))
    expect(local().active?.entry?.name).toBe('Draft.md')
    expect(post.mock.calls.filter(([m]) => m.action === 'saveNew')).toHaveLength(2)
  })

  it('discards only after confirmation and restores the quit warning if navigation fails', async () => {
    const { local, post, choose } = await setup()
    await act(() => local().newNote())
    await act(() => local().edit(draft))
    act(() => { void local().leave(async () => { throw Error('Cannot leave') }) })
    await choose('discard')
    expect(local().dirty).toBe(true)
    expect(post).toHaveBeenLastCalledWith({ action: 'dirty', value: 'true' })
    act(() => { void local().newNote() })
    await choose('discard')
    expect(local().dirty).toBe(false)
    expect(local().opened).toBe(2)
    expect(post.mock.calls.map(([m]) => m.action)).not.toContain('saveNew')
  })
})
