import { useState } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { copyToClipboard } from '@/features/workspace/notes/export'
import {
  createWorkspaceExport,
  exportDownloadUrl,
  listUserExports,
  type UserExport,
} from '@/lib/exports/api'
import { downloadFile } from '@/lib/files/download'
import { queryKeys } from '@/lib/query'
import { subscribeBrowserUserEvents } from '@/lib/user/events'
import { loadNote } from '@/lib/workspace/api'
import { buildFolderPath } from '@/lib/workspace/display'
import type { Folder, Note, NoteMetadata, WorkspaceData } from '@/lib/workspace/types'

export type DownloadFormat = 'markdown' | 'html'

export type DownloadTarget =
  | { type: 'workspace'; label: string }
  | { type: 'note'; label: string; note: NoteMetadata }
  | { type: 'folder'; folder: Folder; label: string }

export type DownloadInput = { format: DownloadFormat; includeFiles: boolean; target: DownloadTarget }

export function useWorkspaceDownloads(getWorkspace: () => WorkspaceData, routeNote: Note | null) {
  const queryClient = useQueryClient()
  const [downloadTarget, setDownloadTarget] = useState<DownloadTarget | null>(null)

  function copyNoteUrl(note: NoteMetadata) {
    const { handle } = getWorkspace().workspace
    const url = new URL(`/${handle}/notes/${note.id}`, window.location.origin)
    void copyToClipboard(url.toString(), 'URL copied.')
  }

  async function copyNoteMarkdown(note: NoteMetadata) {
    try {
      const fullNote = routeNote?.id === note.id ? routeNote : await loadNote(note.workspaceId, note.id)
      if (fullNote) void copyToClipboard(fullNote.content, 'Markdown copied.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Unable to load note.')
    }
  }

  function resourcePath(parentFolderId: string | null, name: string) {
    const folderPath = buildFolderPath(parentFolderId, getWorkspace().folders)
    return folderPath ? `${folderPath}/${name}` : name
  }

  function openDownloadDialogForNote(note: NoteMetadata) {
    setDownloadTarget({ type: 'note', label: resourcePath(note.parentFolderId, note.name), note })
  }

  function openDownloadDialogForFolder(folder: Folder) {
    setDownloadTarget({ type: 'folder', folder, label: resourcePath(folder.parentFolderId, folder.name) })
  }

  function openDownloadDialogForWorkspace() {
    setDownloadTarget({ type: 'workspace', label: getWorkspace().workspace.name })
  }

  function closeDownloadDialog() {
    setDownloadTarget(null)
  }

  async function submitDownload(input: DownloadInput) {
    try {
      await startExport(queryClient, getWorkspace().workspace.id, input)
      setDownloadTarget(current => current === input.target ? null : current)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Unable to start export.')
    }
  }

  return {
    copyNoteUrl, copyNoteMarkdown, downloadTarget, submitDownload, closeDownloadDialog,
    openDownloadDialogForNote, openDownloadDialogForFolder, openDownloadDialogForWorkspace,
  }
}

async function startExport(queryClient: QueryClient, workspaceId: string, input: DownloadInput) {
  const exportRow = await createWorkspaceExport(workspaceId, {
    format: input.format,
    includeFiles: input.includeFiles,
    resourceId:
      input.target.type === 'folder'
        ? input.target.folder.id
        : input.target.type === 'note'
          ? input.target.note.id
          : undefined,
    scope: input.target.type,
  })
  await queryClient.invalidateQueries({ queryKey: queryKeys.userExports() })
  const toastId = `export:${exportRow.id}`
  toast.loading(`Exporting "${exportRow.name}"...`, {
    id: toastId,
    description: 'Preparing export.',
  })
  void waitForExport(exportRow.id)
    .then(async (row) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.userExports() })
      toast.success(`Export for "${row.export.name}" ready.`, {
        id: toastId,
        action: {
          label: 'Download',
          onClick: () => {
            downloadFile(exportDownloadUrl(row.export))
          },
        },
      })
    })
    .catch((error) => {
      toast.error(error instanceof Error ? error.message : 'Export failed.', {
        id: toastId,
      })
    })
}

function waitForExport(exportId: string) {
  return new Promise<UserExport>((resolve, reject) => {
    let checking = false
    let checkAgain = false
    const unsubscribe = subscribeBrowserUserEvents(event => {
      if (event.type === 'exports.invalidate') void check()
    })
    const retries = [15_000, 45_000, 120_000].map(delay => window.setTimeout(check, delay))
    const timeout = window.setTimeout(() => {
      finish(new Error('Export is still preparing. Check Settings > Exports.'))
    }, 5 * 60_000)

    function finish(result: UserExport | Error) {
      window.clearTimeout(timeout)
      for (const timer of retries) window.clearTimeout(timer)
      unsubscribe()
      if (result instanceof Error) reject(result)
      else resolve(result)
    }

    async function check() {
      if (checking) {
        checkAgain = true
        return
      }
      checking = true
      do {
        checkAgain = false
        // A failed status read leaves the job running. Retry on the next
        // notification or fallback timer.
        const result = await listUserExports().catch(() => null)
        const row = result?.exports.find(item => item.export.id === exportId)
        if (!row) continue
        switch (row.export.status) {
          case 'done': return finish(row)
          case 'failed': return finish(new Error(row.export.error || 'Export failed.'))
          case 'expired':
          case 'canceled': return finish(new Error('Export is no longer available.'))
        }
      } while (checkAgain)
      checking = false
    }

    // Catch an export that completed before we subscribed.
    void check()
  })
}
