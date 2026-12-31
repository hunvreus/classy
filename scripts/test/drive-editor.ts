import { editorExtensions } from '@/lib/editor/extensions'
import { editorCommentsExtension } from '@/features/workspace/editor/comment-extension'
import { editorBubbleMenuExtension } from '@/features/workspace/editor/bubble-menu'
import { encodeYjsRelativePosition } from '@/lib/editor/yjs-anchors'
import { editorTooltips } from '@/lib/editor/tooltips'
import { wikilinkExtension } from '@/lib/editor/wikilinks'
import { documentHeadings } from '@/lib/editor/headings'
import type { HeadingSource } from '@/lib/editor/heading-search'
import type { WikilinkTarget } from '@/lib/editor/link-format'
import { addProperty } from '@/lib/editor/properties'
import { markdownShortcuts } from '@/lib/editor/markdown-tools'
import { Textarea } from '@/components/ui/textarea'
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { TableMenu } from '@/features/workspace/editor/table-menu'
import { slashCommandsWithTrigger } from '@/lib/editor/slash-commands'
import * as Y from 'yjs'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { Compartment } from '@codemirror/state'
import { forceParsing } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { markdownEditor, scrollToLine } from '@/features/workspace/editor/setup'
import { livePreview } from '@/lib/editor/live-preview'
import { classyCollab } from '@/vendor/y-codemirror-next/classy-collab'
import { undo } from '@/vendor/y-codemirror-next/y-undomanager'

Object.assign(window, {
  fieldTypography(field: HTMLElement) {
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    flushSync(() => root.render(createElement(Textarea)))
    function typography(el: Element) {
      const {fontFamily, fontSize, fontWeight, lineHeight, color} = getComputedStyle(el)
      return {fontFamily, fontSize, fontWeight, lineHeight, color, placeholder: getComputedStyle(el, '::placeholder').color}
    }
    const result = [typography(field), typography(host.firstElementChild!)]
    root.unmount()
    host.remove()
    return result
  },
  previewFixture() {
    const host = document.createElement('section')
    host.className = 'editor-root'
    document.body.prepend(host)
    const doc = ['---', 'key: value', '---', '# Project', '- [ ] Ship', '- [x] Review', '', '| Area | Owner | Result |', '| :--- | :---: | ---: |', '| Test \\| pipe | | Pass |', '',
      '[![Project logo](Logo.png)](https://example.invalid/)', '[Example](https://example.invalid/page)', '![Remote](https://example.invalid/blocked.png)', '', '```ts', 'const answer = 42', '![[Logo.png]]', '```', '![[Logo.png|Wiki logo]]', '`![[Logo.png]]`', '![[Missing.png]]', '![[Song.mp3]]', '', '## Milestones', '- First item', '  - Nested item', '', '1. Ordered item', '', '> Quoted text'].join('\n')
    const replica = new Y.Doc()
    const text = replica.getText('content')
    text.insert(0, doc)
    const awareness = new Awareness(replica)
    const peer = new Y.Doc()
    const remote = new Awareness(peer)
    const mode = new Compartment()
    const preview = livePreview(() => [{
      id: 'b', kind: 'file', label: 'Logo.png', path: 'Logo.png', contentType: 'image/png', url: '/api/workspaces/a/files/b/content',
    }, {
      id: 'c', kind: 'file', label: 'Song.mp3', path: 'Song.mp3', contentType: 'audio/mpeg', url: '/api/workspaces/a/files/c/content',
    }])
    const view = new EditorView({
      parent: host, doc,
      extensions: [markdownEditor, mode.of(preview), classyCollab(text, awareness)],
    })
    return {
      read: () => view.state.doc.toString(),
      shared: () => text.toString(),
      cursorVisible: () => !!awareness.getLocalState()?.cursor,
      head: () => view.state.selection.main.head,
      switchAndUndo() {
        const from = view.state.doc.toString().indexOf('Project')
        view.dispatch({ changes: { from, to: from + 7, insert: 'Draft' }, selection: { anchor: from } })
        const before = view.state.selection
        view.dispatch({ effects: mode.reconfigure([]) })
        if (!view.state.selection.eq(before)) throw Error('Selection moved')
        undo(view)
      },
      showPreview() { view.dispatch({ effects: mode.reconfigure(preview) }) },
      cursor(target: string | null) {
        const anchor = Y.createRelativePositionFromTypeIndex(text, target ? text.toString().indexOf(target) + 1 : 0)
        remote.setLocalState(target ? { cursor: { anchor, head: anchor }, user: { name: 'Peer' } } : null)
        applyAwarenessUpdate(awareness, encodeAwarenessUpdate(remote, [peer.clientID]), null)
      },
      close() { view.destroy(); host.remove(); peer.destroy(); replica.destroy() },
    }
  },
})

Object.assign(window, {
  documentFixture(source: string, tools?: 'comment' | 'no-files' | 'no-button' | 'bubble' | 'wiki' | 'files' | 'links' | 'drop' | 'headings') {
    const replica = new Y.Doc()
    const text = replica.getText('content')
    text.insert(0, source)
    function peerChange(from: number, to: number, value: string) {
      const peer = new Y.Doc()
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(replica))
      const content = peer.getText('content')
      content.delete(from, to - from)
      content.insert(from, value)
      const update = Y.encodeStateAsUpdate(peer, Y.encodeStateVector(replica))
      peer.destroy()
      return () => Y.applyUpdate(replica, update)
    }
    const mode = new Compartment()
    const anchor = (at: number) => encodeYjsRelativePosition(Y.createRelativePositionFromTypeIndex(text, at))
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const editor: { current: EditorView | null } = { current: null }
    const host: { current: HTMLDivElement | null } = { current: null }
    flushSync(() => root.render(createElement(TableMenu, {
      enabled: true, editor, children: createElement('div', { ref: host, className: 'editor-root' }),
    })))
    let commentSelection = ''
    const commentSlot = new Compartment()
    const targets: WikilinkTarget[] = [
      { id: 'page', kind: 'note', label: 'Other page', path: '', url: '/page', description: '' },
      { id: 'archive', kind: 'note', label: 'Road map', path: 'Archive', description: 'Archive', url: '/archive', updatedAt: '2026-02-01' },
      { id: 'root', kind: 'note', label: 'Road map', path: '', description: '', url: '/root', updatedAt: '2026-01-01' },
    ]
    const format = { syntax: 'wikilink', path: 'relative' } as const
    let release: (() => void) | undefined
    const headings: HeadingSource = {
      noteId: 'current',
      cached: note => note.id === 'page' ? undefined : documentHeadings(note.id === 'root' ? '# Current' : '# Archived'),
      search: async term => documentHeadings('## Workspace section')
        .filter(heading => heading.slug.includes(term)).map(heading => ({ id: 'page', heading })),
      read: () => new Promise(resolve => {
        release = () => resolve(documentHeadings('## Setup advanced\n## Setup'))
      }),
    }
    const comments = tools === 'comment' ? editorCommentsExtension({
      replyBuffer: { current: "" },
      ydoc: replica, activeThreadId: null, canComment: true, threads: [],
      draft: { anchorStart: anchor(5), anchorEnd: anchor(9), selectedText: source.slice(5, 9) },
      user: { id: 'test', name: 'Test', email: null, handle: null, image: null },
      onCancelDraft() {}, onCloseThread() {}, onDeleteMessage() {}, async onEditMessage() { return true },
      onReopenThread() {}, onResolveThread() {}, async onSaveDraft() { return true }, async onSendReply() { return true },
    }) : []
    const view = new EditorView({
      parent: host.current!, doc: source,
      extensions: [
        markdownEditor, slashCommandsWithTrigger,
        tools ? editorTooltips() : [],
        tools === 'bubble' || tools === 'headings' || tools === 'no-button' ? editorBubbleMenuExtension({
          formattingEnabled: true, commentEnabled: tools !== 'no-button',
          links: tools === 'headings' ? { targets: () => targets, format, headings } : undefined,
          onComment(view) {
            const { from, to } = view.state.selection.main
            commentSelection = view.state.sliceDoc(from, to)
            return true
          },
        }) : [],
        tools === 'links' || tools === 'drop' ? editorExtensions({
          workspaceId: 'a', noteId: 'source', canEdit: true,
          linkFormat: { currentFolderPath: 'docs', path: 'relative', syntax: 'markdown' },
          previews: { files: true, notes: true, links: true, markdown: true },
          getWikilinkTargets: () => [
            { id: 'b', kind: 'file', label: 'A (1).pdf', description: 'docs', path: 'docs/A (1).pdf', contentType: 'application/pdf', url: '/api/workspaces/a/files/b/content' },
            { id: 'c', kind: 'note', label: 'Summary', description: '', path: '', url: '/space/notes/c' },
          ],
        })[tools === 'drop' ? 'suggestions' : 'previews']! : [],
        tools === 'wiki' ? wikilinkExtension(() => [
          { id: 'page', kind: 'note', label: 'Page', path: '', url: '/page', description: 'Page' },
        ]) : [],
        tools === 'headings' ? wikilinkExtension(() => targets, {
          linkFormat: format, headings, previews: { notes: false, files: false },
        }) : [],
        mode.of(livePreview(() => tools === 'files' || tools === 'no-files' ? [{
          id: 'b', kind: 'file', label: 'Logo.png', path: 'assets/Logo.png', contentType: 'image/png', url: '/api/workspaces/a/files/b/content',
        }] : [], '', tools === 'no-files' ? { previews: { files: false, links: true } } : {})), markdownShortcuts, classyCollab(text, null),
        commentSlot.of(comments),
        EditorView.theme({ '&': { height: '320px' }, '.cm-scroller': { overflow: 'auto' } }),
      ],
    })
    editor.current = view
    return {
      view,
      parse() { return forceParsing(view, view.state.doc.length, 3000) },
      jumpToLine: (number: number) => scrollToLine(view, number),
      read: () => [view.state.doc.toString(), text.toString()],
      releaseHeadings() {
        if (!release) return false
        release()
        release = undefined
        return true
      },
      commentSelection: () => commentSelection,
      addProperty: () => addProperty(view),
      head: () => view.state.selection.main.head,
      taskGap() {
        const head = view.state.selection.main.head
        const line = view.state.doc.lineAt(head)
        const box = view.domAtPos(head).node
        const row = (box instanceof Element ? box : box.parentElement)?.closest('.cm-line')
        const checkbox = row?.querySelector('input')?.getBoundingClientRect()
        return view.coordsAtPos(line.from + 6)!.left - checkbox!.right
      },
      column: () => {
        const pos = view.state.selection.main.head
        const line = view.state.doc.lineAt(pos)
        return pos - line.from <= line.text.indexOf('|', 1) ? 0 : 1
      },
      line: () => view.state.doc.lineAt(view.state.selection.main.head).number,
      focus(anchor = view.state.doc.length) {
        view.dispatch({ selection: { anchor }, scrollIntoView: true })
        view.focus()
      },
      sourceMode() { view.dispatch({ effects: mode.reconfigure([]) }) },
      remountComments() {
        view.dispatch({ effects: commentSlot.reconfigure([]) })
        view.dispatch({ effects: commentSlot.reconfigure(comments) })
      },
      deleteAnchor() { text.delete(text.toString().indexOf('text'), 4) },
      peerChange,
      replaceFromPeer(from: number, to: number, value: string) {
        peerChange(from, to, value)()
      },
      remote() { text.insert(text.toString().indexOf('Body'), 'Remote\r\n') },
      undo() { undo(view) },
      close() { view.destroy(); root.unmount(); container.remove(); replica.destroy() },
    }
  },
})
