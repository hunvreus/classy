import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { attachmentTools, insertLocal } from './attachments'
import { FileText } from '@/components/icons'
import type { EditorPreferences } from '@/lib/user/config'
import { fileTypeForExtension } from '@/lib/workspace/file-types'
import { ContentsTab } from '../details/details-sidebar-contents'
import { DocumentEditor, type EditorSession } from '../editor/document-editor'
import { DocumentInfo } from '../files/file-info'
import { FileContent } from '../files/file-viewer'
import { editorStatsLabel } from '../page/content-model'
import { DocumentView } from '../page/document-view'
import { useDetailsPanel } from '../page/document-layout'
import type { ScrollChange } from '../scroll'
import type { LocalFiles } from './use-local-files'
import { localPropertyKey } from '@/lib/editor/property-hints'
import { diskMessage, draftFilename, type LocalDocument as DocumentState, type PreviewFile } from './files'
import { LocalActions, LocalDrop } from './sidebar'
import { useLocalPath } from './use-local-path'

type PreviewData = Pick<PreviewFile, 'file' | 'type'>

function LinkedPreview({ local, path, close }: { local: LocalFiles; path: string; close: () => void }) {
  const [file, setFile] = useState<PreviewData>()
  const [error, setError] = useState<string>()
  const id = local.active?.entry?.id
  useLayoutEffect(() => {
    if (!id) return
    let disposed = false
    void local.disk.reference(id, path).then(
      result => { if (!disposed) setFile(result) },
      reason => { if (!disposed) setError(diskMessage(reason)) },
    )
    return () => { disposed = true }
  }, [local.disk, id, path])
  return (
    <Dialog open onOpenChange={value => { if (!value) close() }}>
      <DialogContent className="flex h-[80svh] flex-col sm:max-w-4xl" aria-describedby={undefined}>
        <DialogTitle className="truncate pr-8">{path.split('/').at(-1)}</DialogTitle>
        {file ? <Preview file={file} onScrollChange={() => {}} />
          : error ? <p role="alert">{error}</p> : <p role="status">Loading preview…</p>}
      </DialogContent>
    </Dialog>
  )
}

function Preview({ file, onScrollChange }: { file: PreviewData; onScrollChange: ScrollChange }) {
  const [url, setUrl] = useState('')
  const [attempt, setAttempt] = useState(0)
  useLayoutEffect(() => {
    const src = URL.createObjectURL(file.file)
    setUrl(src)
    return () => URL.revokeObjectURL(src)
  }, [file.file, attempt])
  if (!url) return <p role="status">Loading preview…</p>
  return (
    <FileContent
      key={url}
      url={url}
      onScrollChange={onScrollChange}
      retry={() => setAttempt(attempt + 1)}
      file={{
        name: file.file.name,
        kind: file.type?.kind ?? 'document',
        mimeType: file.file.type,
        size: file.file.size,
      }}
    />
  )
}

function LocalInfo({ file, name, content, path }: { file: DocumentState; name: string; content: string; path?: string }) {
  const mimeType = file.markdown ? 'text/markdown' : fileTypeForExtension(name.split('.').pop() ?? '')?.mimeType
  return <DocumentInfo location={path} file={{
    name,
    createdAt: file.createdAt,
    updatedAt: file.updatedAt,
    mimeType: mimeType ?? (file.text === null ? file.file.type : 'text/plain'),
    size: file.text === null ? file.file.size : new Blob([content]).size,
  }} />
}

export function LocalDocument({ local, file, preferences }: { local: LocalFiles; file: DocumentState; preferences: EditorPreferences }) {
  const path = useLocalPath(local.disk, file.entry?.id, local.refreshed)
  const view = local.editor
  const [linked, setLinked] = useState<string>()
  const latest = useRef(local)
  latest.current = local
  const tools = useCallback(() => ({
    markdown: {
      properties: { previews: preferences.previews },
      previews: attachmentTools(local.disk, file.entry?.id, (source, insert) => latest.current.attach(source, insert), setLinked, local.refreshed),
    },
  }), [local.disk, file.entry?.id, local.refreshed, preferences.previews])
  const details = useDetailsPanel('classy:local-details', file.markdown)
  const [visual, setVisual] = useState(preferences.previews.markdown)
  const [content, setContent] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  // First save and Save as assign a path without replacing the editing session.
  const connect = useCallback((session: EditorSession) => {
    if (file.text === null) return
    const editor = session.open(file.text, { mode: 'live' })
    editor.focus()
    if (!file.markdown) return
    function drop(event: Event) {
      if (!(event instanceof CustomEvent)) return
      event.preventDefault()
      const pos = editor.posAtCoords(event.detail, false)
      insertLocal(editor, latest.current.attach, 'drop', pos)
    }
    editor.dom.addEventListener('insert-local-files', drop)
    return () => editor.dom.removeEventListener('insert-local-files', drop)
  }, [local.opened])
  useLayoutEffect(() => {
    setLinked(undefined)
    setVisual(preferences.previews.markdown)
  }, [local.opened])
  const showStats = preferences.showEditorStats && file.text !== null
  const observe = !file.entry || showStats || details.open
  useLayoutEffect(() => {
    if (observe && view.current) setContent(view.current.state.doc.toString())
    return () => clearTimeout(timer.current)
  }, [local.opened, observe])
  const name = useMemo(() => file.entry?.name ?? draftFilename(content), [file.entry, content])
  return (
    <LocalDrop local={local} className="relative flex min-h-0 min-w-0 flex-1">
      {linked && <LinkedPreview key={linked} local={local} path={linked} close={() => setLinked(undefined)} />}
      <DocumentView
        editor={file.text !== null ? view : undefined}
        editable
        files={{ save: local.disk.download }}
        preview={file.text === null}
        panel={details}
        header={{
          filename: name,
          title: path,
          updatedAt: file.updatedAt,
          statsLabel: editorStatsLabel({ content }, showStats),
          mode: file.markdown ? { visual, onChange: setVisual } : undefined,
          tools: local.slowRead && <span role="status" className="sr-only">Opening {local.slowRead.name}…</span>,
          actions: {
            label: 'Local file actions',
            disabled: local.busy,
            items: (
              <>
                {file.text !== null && (
                  <DropdownMenuItem onSelect={() => void local.save('saveAs')}>
                    <FileText /> Save as…
                  </DropdownMenuItem>
                )}
                {file.entry && <LocalActions local={local} entry={file.entry} menu="document" />}
              </>
            ),
          },
          save: file.text === null ? undefined : {
            disabled: local.busy || (!!file.entry && !local.dirty),
            onClick: () => void local.save('save'),
          },
        }}
        tabs={{
          details: <LocalInfo file={file} name={name} path={path} content={content} />,
          contents: file.markdown ? <ContentsTab content={content} view={view} /> : undefined,
        }}
      >
        {onScrollChange => file.text !== null ? (
          <DocumentEditor
            key={local.opened}
            documentKey={localPropertyKey(path)}
            view={view}
            connect={connect}
            tools={tools}
            editable
            busy={local.busy}
            markdown={file.markdown}
            visual={visual}
            preferences={preferences}
            onEdit={(text, pending) => {
              local.edit(text, pending)
              if (!observe) return
              clearTimeout(timer.current)
              timer.current = setTimeout(() => setContent(text.toString()), 150)
            }}
            onScrollChange={onScrollChange}
          />
        ) : (
          <Preview key={local.opened} file={file} onScrollChange={onScrollChange} />
        )}
      </DocumentView>
    </LocalDrop>
  )
}
