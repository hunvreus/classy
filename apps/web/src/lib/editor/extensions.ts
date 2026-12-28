import { toast } from 'sonner'
import { uploadNoteFile } from '@/lib/files/uploads'
import { editorFileSelectExtension, editorFileUploadExtension } from '@/lib/editor/file-uploads'
import { editorPreviewExtension } from '@/lib/editor/preview-extension'
import type { MarkdownExtras } from './markdown-tools'
import { wikilinkExtension } from '@/lib/editor/wikilinks'
import type { HeadingSource } from './heading-search'
import { notePath } from './inline-actions'
import type { LinkFormatOptions, WikilinkTarget } from '@/lib/editor/link-format'
import { imageOnlyCategories, uploadPreflightError, allowedCategories, type AllowedFileCategories } from '@/lib/workspace/file-types'
import type { EditorPreviewPreferences } from '@/lib/user/config'

type EditorOptions = {
  allowedFileCategories?: Partial<AllowedFileCategories> | null
  canEdit: boolean
  getWikilinkTargets: () => WikilinkTarget[]
  headings?: HeadingSource
  linkFormat: LinkFormatOptions
  noteId: string
  workspaceId: string
  previews: EditorPreviewPreferences
}

export function editorExtensions({
  allowedFileCategories, canEdit, getWikilinkTargets, headings, linkFormat, noteId, workspaceId,
  previews,
}: EditorOptions): MarkdownExtras {
  const localFileContext = { noteId, workspaceId }
  const upload = {
    ...localFileContext,
    allowed: allowedCategories(allowedFileCategories),
    enabled: canEdit,
    linkFormat,
  }
  return {
    files: previews.files ? getWikilinkTargets : undefined,
    folder: linkFormat.currentFolderPath,
    properties: {
      previews,
      targets: getWikilinkTargets,
      upload: canEdit ? {
        categories: upload.allowed,
        async save(file, image) {
          const error = uploadPreflightError(file, image ? imageOnlyCategories(upload.allowed) : upload.allowed)
          if (error) {
            toast.error(error)
            return
          }
          return (await uploadNoteFile({ file, noteId, workspaceId })).path
        },
      } : undefined,
    },
    suggestions: [
      notePath.of(() => getWikilinkTargets().find(note => note.id === noteId && note.kind === 'note')?.url),
      editorFileUploadExtension(upload, getWikilinkTargets),
      editorFileSelectExtension(upload),
      wikilinkExtension(getWikilinkTargets, {
        headings,
        livePreview: previews.markdown,
        previews,
        linkFormat,
      }),
    ],
    previews: editorPreviewExtension({
      folder: linkFormat.currentFolderPath,
      targets: getWikilinkTargets,
      previews,
      localFileContext,
    }),
  }
}
