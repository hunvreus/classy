import { replacementEdits } from '@classy/contracts/merge'
import { ChangeSet, Compartment, EditorState, Transaction, type Extension, type Text } from '@codemirror/state'
import { EditorView, placeholder } from '@codemirror/view'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { pendingMath, resumeMath } from '@/lib/editor/math'
import { closeInline, inlineActions, type InlineRequest } from '@/lib/editor/inline-actions'
import { markdownTools, type MarkdownExtras } from '@/lib/editor/markdown-tools'
import { pendingPropertyControls, propertyDocument } from '@/lib/editor/properties'
import { hasPropertyInput, propertySession, resumeProperties, type PropertySession } from '@/lib/editor/property-session'
import { editorTooltips } from '@/lib/editor/tooltips'
import type { EditorPreferences } from '@/lib/user/config'
import { watchScroll, type ScrollChange } from '../scroll'
import { editorBubbleMenuExtension } from './bubble-menu'
import type { FilePickerOptions } from './file-picker'
import { InlineTools } from './inline-tools'
import type { LinkOptions } from './link-input'
import { markdownEditor, textEditor } from './setup'
import { TableMenu } from './table-menu'
import { useEditorCompartment } from './use-editor-compartment'

export type EditorSession = {
  open: (doc: Text | string, options: { mode: Binding; extensions?: Extension }) => EditorView
  lock: (extensions?: Extension) => void
}

type EditorTools = {
  markdown?: MarkdownExtras
  links?: LinkOptions
  commentEnabled?: boolean
  onComment?: (view: EditorView) => boolean
}

type Props = {
  documentKey?: string
  view: RefObject<EditorView | null>
  connect: (session: EditorSession) => void | (() => void)
  editable: boolean
  busy?: boolean
  markdown: boolean
  visual: boolean
  preferences: Pick<EditorPreferences, 'slashCommandsEnabled' | 'formattingToolbarEnabled' | 'editorTextSize'>
  tools?: (canEdit: boolean) => EditorTools
  files?: FilePickerOptions
  onEdit?: (text: Text, pendingInput: boolean) => void
  onScrollChange: ScrollChange
}

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect
const access = new Compartment()
const source = new Compartment()
type Binding = 'snapshot' | 'live' | 'locked'
type PendingInput = {
  key: string
  doc: Text
  properties?: PropertySession
  math?: ReturnType<typeof pendingMath>
}

function resumeInput(pending: PendingInput, doc: Text | string) {
  const { doc: before, properties, math } = pending
  const extensions: Extension[] = properties ? [resumeProperties(properties)] : []
  if (math) {
    const changes = ChangeSet.of(replacementEdits(before.toString(), doc.toString()), before.length, '\n')
    extensions.push(resumeMath(math, changes))
  }
  return extensions
}

function hasPendingInput(state: EditorState) {
  return hasPropertyInput(state) || !!pendingMath(state)
}

// Temporary disk operations block edits without taking focus away from the document.
function editorAccess(editable: boolean, busy: boolean, pending = false) {
  return [EditorState.readOnly.of(!editable || busy), EditorView.editable.of(editable), pendingPropertyControls.of(pending || (editable && busy))]
}

export function DocumentEditor({
  documentKey, view, connect, editable, busy = false, markdown, visual, preferences, tools, files, onEdit, onScrollChange,
}: Props) {
  const { slashCommandsEnabled, formattingToolbarEnabled, editorTextSize } = preferences
  const host = useRef<HTMLDivElement>(null)
  const [inline, setInline] = useState<InlineRequest | null>(null)
  function closePicker() {
    if (inline) closeInline(inline)
    setInline(null)
  }
  const current = useRef({ editable, busy, onEdit, onScrollChange, documentKey })
  current.current = { editable, busy, onEdit, onScrollChange, documentKey }
  const pending = useRef<PendingInput | undefined>(undefined)
  // A locked binding still owns its edits until it is replaced. An
  // intermediate snapshot must never overwrite that session.
  const binding = useRef<Binding>('snapshot')
  const build = useCallback((source: Binding) => {
    if (!markdown) return textEditor
    const canEdit = source === 'live' && editable
    const extra = tools?.(canEdit)
    return [
      markdownEditor,
      documentKey ? propertyDocument.of(documentKey) : [],
      inlineActions.of(setInline),
      placeholder('Start writing...'),
      editorBubbleMenuExtension({
        formattingEnabled: formattingToolbarEnabled && canEdit,
        links: extra?.links,
        commentEnabled: extra?.commentEnabled ?? false,
        onComment: extra?.onComment,
      }),
      markdownTools({ visual, slashCommandsEnabled, ...extra?.markdown }),
    ]
  }, [documentKey, editable, markdown, visual, slashCommandsEnabled, formattingToolbarEnabled, tools])
  const configure = useEditorCompartment(view, binding, build)

  useClientLayoutEffect(() => {
    const parent = host.current!
    let stop: (() => void) | undefined
    function retainInput() {
      const state = view.current?.state
      if (!state || binding.current === 'snapshot') return
      const key = state.facet(propertyDocument)
      const session = state.field(propertySession, false)
      const properties = session && (session.edits.size || session.draft) ? session : undefined
      const math = pendingMath(state)
      pending.current = key && (properties || math) ? { key, doc: state.doc, properties, math } : undefined
    }
    const disconnect = connect({
      open(doc, { mode, extensions = [] }) {
        const editor = view.current
        const snapshot = mode === 'snapshot'
        const { editable, busy } = current.current
        const permissions = editorAccess(mode === 'live' && editable, busy, snapshot && editable)
        if (editor && binding.current === 'locked' && !snapshot) {
          // Apply intervening edits while both writers are detached. The
          // server's text must bypass typing filters and never echo to Yjs.
          const changes = replacementEdits(editor.state.doc.toString(), doc.toString())
          if (changes.length) editor.dispatch({ changes, filter: false, annotations: Transaction.addToHistory.of(false) })
          binding.current = mode
          editor.dispatch({ effects: [
            configure.reconfigure(mode), access.reconfigure(permissions), source.reconfigure(extensions),
          ] })
          return editor
        }
        retainInput()
        if (pending.current?.key !== current.current.documentKey) pending.current = undefined
        const resume = snapshot ? undefined : pending.current
        if (!snapshot) pending.current = undefined
        const selection = view.current?.state.selection.main
        const state = EditorState.create({
          doc,
          selection: selection && {
            anchor: Math.min(selection.anchor, doc.length),
            head: Math.min(selection.head, doc.length),
          },
          extensions: [
            configure.of(mode),
            resume ? resumeInput(resume, doc) : [],
            editorTooltips(),
            access.of(permissions),
            EditorView.theme({}, { dark: document.documentElement.classList.contains('dark') }),
            EditorView.updateListener.of(update => {
              const { onEdit } = current.current
              if (onEdit) {
                const pending = hasPendingInput(update.state)
                if (update.docChanged || pending !== hasPendingInput(update.startState)) onEdit(update.state.doc, pending)
              }
              if (update.transactions.some(transaction => transaction.isUserEvent('select.image'))) setInline(null)
            }),
            source.of(extensions),
          ],
        })
        binding.current = mode
        if (view.current) {
          // Reuse the preview view without recording an edit.
          setInline(null)
          view.current.setState(state)
        } else {
          view.current = new EditorView({ parent, state })
          stop = watchScroll(view.current.scrollDOM, scrolled => current.current.onScrollChange(scrolled))
        }
        return view.current
      },
      lock(extensions = []) {
        if (binding.current === 'live') binding.current = 'locked'
        // Detach observers before disposing their Y.Doc, even if the next
        // session will supply the same CodeMirror plugin types.
        setInline(null)
        view.current?.dispatch({ effects: [access.reconfigure(editorAccess(false, false)), source.reconfigure(extensions)] })
      },
    })
    return () => {
      stop?.()
      retainInput()
      setInline(null)
      binding.current = 'snapshot'
      view.current?.destroy()
      view.current = null
      disconnect?.()
    }
  }, [connect, configure, view])

  useClientLayoutEffect(() => {
    const editor = view.current
    if (!editor) return
    const enabled = binding.current === 'live' && editable
    if (editor.state.readOnly === (!enabled || busy) && editor.state.facet(EditorView.editable) === enabled) return
    editor.dispatch({ effects: access.reconfigure(editorAccess(enabled, busy)) })
  }, [editable, busy, view])

  return (
    <main className="min-h-0 flex-1 bg-background">
      <div className="editor-shell min-w-0" data-width="constrained">
        {markdown && <InlineTools request={inline} close={closePicker} files={files} />}
        <TableMenu editor={view} enabled={markdown && visual && editable}>
          <div ref={host} className={`editor-root editor-size-${editorTextSize}`} />
        </TableMenu>
      </div>
    </main>
  )
}
