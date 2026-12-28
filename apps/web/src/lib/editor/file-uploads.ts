import { dropText, fileDrops } from './file-drop'
import { canEdit } from './helpers'
import { filePicker, requestInline, openFileSelect, type FileSelectMode } from './inline-actions'
import { stageAttachment } from '@/lib/offline/attachments'
import { EditorSelection } from '@codemirror/state'
import { dropCursor, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { toast } from 'sonner'

import { uploadNoteFile } from '@/lib/files/uploads'
import { formatInternalLink, formatUploadedFileLink, type LinkFormatOptions, type WikilinkTarget } from '@/lib/editor/link-format'
import {
  type AllowedFileCategories,
  imageOnlyCategories,
  uploadPreflightError,
} from '@/lib/workspace/file-types'

type FileUploadOptions = {
  allowed: AllowedFileCategories
  enabled: boolean
  linkFormat: LinkFormatOptions
  noteId: string
  workspaceId: string
}

// Each picker or upload retains its own insertion point across concurrent edits.
const uploadPositions = ViewPlugin.define(() => {
  const pending = new Set<{ position: number }>()
  return {
    pending,
    update(update: ViewUpdate) {
      if (!update.docChanged) return
      for (const target of pending) target.position = update.changes.mapPos(target.position, 1)
    },
  }
})

export function editorFileUploadExtension(options: FileUploadOptions, getTargets: () => WikilinkTarget[]) {
  return [
    uploadPositions,
    dropCursor(),
    fileDrops({
      enabled: options.enabled,
      workspaceLink(id) {
        const targets = getTargets()
        const file = targets.find(target => target.kind === 'file' && target.id === id)
        return file && formatInternalLink(file, targets, options.linkFormat)
      },
      upload(view, files, position) {
        void insertFilesIntoEditor(view, files, options, position, 'drop')
      },
    }),
    EditorView.domEventHandlers({
      paste(event, view) {
        if (!options.enabled || !canEdit(view.state) || !event.clipboardData?.files.length) {
          return false
        }

        event.preventDefault()
        void insertFilesIntoEditor(view, Array.from(event.clipboardData.files), options, view.state.selection.main.from)
        return true
      },
    }),
  ]
}

export function editorFileSelectExtension(options: FileUploadOptions) {
  const picker = ViewPlugin.fromClass(
    class {
      constructor(private view: EditorView) {
      }

      update(update: ViewUpdate) {
        for (const transaction of update.transactions) {
          for (const effect of transaction.effects) {
            if (effect.is(openFileSelect)) {
              const { mode, position } = effect.value
              const view = this.view
              if (!options.enabled || !canEdit(view.state)) continue
              const doc = update.state.doc
              requestInline(view, {
                kind: 'insert', mode, from: position, to: position,
                upload: async files => {
                  if (view.state.doc !== doc) {
                    toast.error('The note changed. Reopen the editor action and try again.')
                    return false
                  }
                  return insertFilesIntoEditor(view, files, options, position, mode)
                },
              })
            }
          }
        }
      }
    },
  )
  return [filePicker.of(options.enabled), picker]
}

async function insertFilesIntoEditor(
  view: EditorView,
  files: Array<File>,
  options: FileUploadOptions,
  initialPosition: number,
  mode?: FileSelectMode | 'drop',
) {
  const pending = view.plugin(uploadPositions)?.pending
  if (!pending) return false
  let inserted = false
  const target = { position: initialPosition }
  pending.add(target)
  try {
    const allowed = mode === 'image' ? imageOnlyCategories(options.allowed) : options.allowed

    for (const file of files) {
      if (!view.dom.isConnected || !canEdit(view.state)) return false
      let progress: number | string | undefined
      try {
        const preflightError = uploadPreflightError(file, allowed)
        if (preflightError) {
          toast.error(preflightError)
          continue
        }

        const offline = view.dom.dataset.offline === 'true'
        if (!offline && mode !== 'image') progress = toast.loading('Uploading ' + file.name)
        const staged = offline && await stageAttachment(options.workspaceId, options.noteId, file, options.linkFormat)
        const markdown = staged ? staged.marker : await uploadMarkdown(options, file)
        if (!view.dom.isConnected || !canEdit(view.state) || (staged && view.dom.dataset.offline !== 'true')) {
          if (staged) {
            await staged.discard()
            toast.warning('The note changed. Add ' + file.name + ' again.')
          } else {
            toast.warning('Uploaded ' + file.name + ' to the workspace, but the note closed before insertion.')
          }
          return false
        }
        const position = target.position
        let text = markdown
        if (mode === 'drop') text = dropText(view.state.doc, position, markdown)
        else if (mode) text = (view.state.doc.lineAt(position).from < position ? '\n' : '') + markdown + '\n'
        else if (!offline && shouldInsertBlockBreak(view, position)) text = '\n' + markdown + '\n'
        const cursor = view.state.selection.main

        view.dispatch({
          changes: { from: position, insert: text },
          scrollIntoView: Boolean(mode && mode !== 'drop'),
          userEvent: mode === 'drop' ? 'input.drop' : 'input',
          selection: cursor.empty && cursor.head === position && view.state.selection.ranges.length === 1
            ? EditorSelection.cursor(position + text.length) : undefined,
        })
        inserted = true
        if (offline) toast.success('Attachment saved for upload when this note reconnects')
        else if (progress != null) toast.success('Uploaded ' + file.name, { id: progress })
        progress = undefined
      } catch (error) {
        toast.error(error instanceof Error ? error.message : `Unable to upload ${file.name}`)
      } finally {
        if (progress != null) toast.dismiss(progress)
      }
    }
    return inserted
  } finally {
    pending.delete(target)
  }
}

async function uploadMarkdown(options: FileUploadOptions, file: File) {
  const { noteId, workspaceId, linkFormat } = options
  const row = await uploadNoteFile({ file, noteId, workspaceId })
  return markdownForUploadedFile(row.name, row.href, row.path, row.mimeType, linkFormat)
}

/**
 * Formats uploaded files for insertion into canonical Markdown content.
 * Inputs: final reserved file name, relative href, workspace path, MIME type, and link format.
 */
export function markdownForUploadedFile(
  fileName: string,
  href: string,
  path: string,
  mimeType: string,
  linkFormat: LinkFormatOptions = {
    path: 'absolute',
    syntax: 'wikilink',
  },
) {
  return formatUploadedFileLink(fileName, href, path, mimeType, linkFormat)
}

function shouldInsertBlockBreak(view: EditorView, position: number) {
  if (view.state.doc.length === 0) {
    return false
  }

  const line = view.state.doc.lineAt(Math.min(position, view.state.doc.length))
  return line.length > 0
}
