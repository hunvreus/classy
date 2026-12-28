import { Compartment, EditorState, type Extension, type Text } from '@codemirror/state'
import { EditorView, placeholder } from '@codemirror/view'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { inlineActions, type InlineRequest } from '@/lib/editor/inline-actions'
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
  lock: () => void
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
  onEdit?: (text: Text, pendingProperties: boolean) => void
  onScrollChange: ScrollChange
}

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect
const access = new Compartment()
type Binding = 'snapshot' | 'live' | 'locked'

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
  const current = useRef({ editable, busy, onEdit, onScrollChange, documentKey })
  current.current = { editable, busy, onEdit, onScrollChange, documentKey }
  const pending = useRef<{ key: string; session: PropertySession } | undefined>(undefined)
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
    function retainProperties() {
      const state = view.current?.state
      if (!state || binding.current === 'snapshot') return
      const key = state.facet(propertyDocument)
      const session = state.field(propertySession, false)
      pending.current = key && session && (session.edits.size || session.draft) ? { key, session } : undefined
    }
    const disconnect = connect({
      open(doc, { mode, extensions = [] }) {
        retainProperties()
        if (pending.current?.key !== current.current.documentKey) pending.current = undefined
        const snapshot = mode === 'snapshot'
        const resume = !snapshot && pending.current ? resumeProperties(pending.current.session) : []
        if (!snapshot) pending.current = undefined
        const selection = view.current?.state.selection.main
        const state = EditorState.create({
          doc,
          selection: selection && {
            anchor: Math.min(selection.anchor, doc.length),
            head: Math.min(selection.head, doc.length),
          },
          extensions: [
            configure(mode),
            resume,
            editorTooltips(),
            access.of(editorAccess(mode === 'live' && current.current.editable, current.current.busy, snapshot && current.current.editable)),
            EditorView.theme({}, { dark: document.documentElement.classList.contains('dark') }),
            EditorView.updateListener.of(update => {
              const { onEdit } = current.current
              if (onEdit) {
                const pending = hasPropertyInput(update.state)
                if (update.docChanged || pending !== hasPropertyInput(update.startState)) onEdit(update.state.doc, pending)
              }
              if (update.transactions.some(transaction => transaction.isUserEvent('select.image'))) setInline(null)
            }),
            extensions,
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
      lock() {
        if (binding.current === 'live') binding.current = 'locked'
        view.current?.dispatch({ effects: access.reconfigure(editorAccess(false, false)) })
      },
    })
    return () => {
      stop?.()
      retainProperties()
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
        {markdown && <InlineTools request={inline} close={() => setInline(null)} files={files} />}
        <TableMenu editor={view} enabled={markdown && visual && editable}>
          <div ref={host} className={`editor-root editor-size-${editorTextSize}`} />
        </TableMenu>
      </div>
    </main>
  )
}
