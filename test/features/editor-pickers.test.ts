// @vitest-environment jsdom
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, expect, it, vi } from 'vitest'
import { markdownEditor } from '@/features/workspace/editor/setup'
import { livePreview } from '@/lib/editor/live-preview'
import { editorFileSelectExtension } from '@/lib/editor/file-uploads'
import { applyInline, closeInline, inlineActions, openFileSelect, type InlineRequest } from '@/lib/editor/inline-actions'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const source = 'Intro\n\n~~~js\nCode\n~~~\n\nAfter'
const access = new Compartment()
let view: EditorView

afterEach(() => view?.destroy())

function open(kind: 'language' | 'insert') {
  const requests: InlineRequest[] = []
  view = new EditorView({
    parent: document.body, doc: source,
    extensions: [
      access.of([]), markdownEditor, livePreview(), inlineActions.of(request => requests.push(request)),
      editorFileSelectExtension({
        workspaceId: 'w', noteId: 'n', enabled: true, linkFormat: { syntax: 'markdown', path: 'relative' },
        allowed: { images: true, audio: true, video: true, documents: true },
      }),
    ],
  })
  if (kind === 'language') view.dom.querySelector<HTMLButtonElement>('.cm-code-language')!.click()
  else view.dispatch({ effects: openFileSelect.of({ mode: 'image', position: source.indexOf('After') }) })
  expect(requests).toHaveLength(1)
  expect(requests[0].kind).toBe(kind)
  return requests[0]
}

for (const kind of ['insert', 'language'] as const) {
  it('maps the ' + kind + ' picker through edits elsewhere', () => {
    const { target } = open(kind)
    view.dispatch({ changes: [{ from: 0, insert: 'Before\n' }, { from: source.length, insert: '!' }] })
    expect(applyInline(target, 'ts')).toBe(true)
    const result = kind === 'language' ? source.replace('js', 'ts') : source.replace('After', 'tsAfter')
    expect(view.state.sliceDoc()).toBe('Before\n' + result + '!')
  })

  it.each(['overlap', 'lock', 'close'])('rejects a stale ' + kind + ' picker after %s', reason => {
    const request = open(kind)
    if (reason === 'close') closeInline(request)
    if (reason === 'overlap') view.dispatch({ changes: { from: request.target.from, insert: 'Peer' } })
    if (reason === 'lock') {
      view.dispatch({ effects: access.reconfigure(EditorState.readOnly.of(true)) })
      view.dispatch({ effects: access.reconfigure([]) })
    }
    const doc = view.state.doc
    expect(applyInline(request.target, 'ts')).toBe(false)
    expect(view.state.doc).toBe(doc)
  })
}

it('rejects a language change if the fence is gone but the token survived', () => {
  const { target } = open('language')
  const from = source.indexOf('~~~')
  view.dispatch({ changes: { from, to: from + 3 } })
  expect(applyInline(target, 'ts')).toBe(false)
  expect(view.state.sliceDoc()).toBe(source.replace('~~~', ''))
})
