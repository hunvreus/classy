import { useEffect, type RefObject } from 'react'
import type { EditorView } from '@codemirror/view'
import { openSearchPanel } from '@codemirror/search'
import { toast } from 'sonner'
import type { DocumentFiles, DocumentFormat } from '../notes/document-download'
import { canEdit } from '@/lib/editor/helpers'
import { addProperty, finishPropertyEdit } from '@/lib/editor/properties'
import { handleModeShortcut, matchesShortcut } from '@/lib/editor/shortcuts'
import { DocumentLayout, type DocumentLayoutProps } from './document-layout'

export function DocumentView({ header, editor, editable, files, ...layout }: DocumentLayoutProps & {
  editor?: RefObject<EditorView | null>
  editable?: boolean
  files?: DocumentFiles
}) {
  const { mode, actions } = header
  function changeMode(visual: boolean) {
    const view = editor?.current
    if (mode?.visual && view && !finishPropertyEdit(view)) return
    mode?.onChange(visual)
  }

  useEffect(() => {
    if (!mode || !editor) return
    function shortcut(event: KeyboardEvent) {
      const view = editor?.current
      if (!view || !mode) return
      handleModeShortcut(event, view.dom, () => {
        // Visual widgets such as task checkboxes disappear in Markdown mode.
        view.focus()
        changeMode(!mode.visual)
      })
    }
    document.addEventListener('keydown', shortcut, true)
    return () => document.removeEventListener('keydown', shortcut, true)
  }, [editor, mode])

  async function download(format: DocumentFormat) {
    const view = editor?.current
    if (!view || !header.filename) return
    try {
      const { downloadDocument } = await import('../notes/document-download')
      await downloadDocument(view, header.filename, format, files ?? {})
    } catch {
      toast.error(format === 'print' ? 'Couldn’t print this note.' : 'Couldn’t download this note.')
    }
  }
  function insertProperty() {
    const view = editor?.current
    if (!view || !mode) return
    if (!canEdit(view.state)) {
      toast.error('This note is currently read-only.')
      return
    }
    if (!addProperty(view)) {
      toast.error('Edit these properties in Markdown mode.')
      return
    }
    if (!mode.visual) mode.onChange(true)
  }
  return (
    <DocumentLayout
      {...layout}
      header={{
        ...header,
        mode: mode && { ...mode, onChange: changeMode },
        actions: editor && actions ? {
          ...actions,
          find: () => { if (editor.current) openSearchPanel(editor.current) },
          properties: mode && editable ? insertProperty : undefined,
          download: mode ? download : undefined,
        } : actions,
      }}
      onKeyDown={event => {
        if (mode && editable && event.target instanceof Element && event.target.matches('.cm-content') &&
            matchesShortcut(event.nativeEvent, 'property')) {
          event.preventDefault()
          if (!event.repeat) insertProperty()
        }
      }}
    />
  )
}
