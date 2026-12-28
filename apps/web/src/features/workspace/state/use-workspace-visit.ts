import { useEffect } from 'react'

import { recordWorkspaceVisit } from '@/lib/workspace/functions'

type Options = {
  enabled?: boolean
  folderId?: string
  noteId?: string
  workspaceId: string | null
}

export function useWorkspaceVisit({ enabled = true, folderId, noteId, workspaceId }: Options) {
  useEffect(() => {
    if (!enabled || !workspaceId) {
      return
    }

    const resource = noteId
      ? { resourceId: noteId, resourceType: 'note' as const }
      : folderId
        ? { resourceId: folderId, resourceType: 'folder' as const }
        : null

    if (!resource) {
      return
    }

    let timeout: number
    const schedule = () => {
      window.clearTimeout(timeout)
      if (document.visibilityState !== 'visible') return
      timeout = window.setTimeout(() => {
        document.removeEventListener('visibilitychange', schedule)
        void recordWorkspaceVisit({ data: { ...resource, workspaceId } }).catch(() => {})
      }, 300)
    }
    document.addEventListener('visibilitychange', schedule)
    schedule()
    return () => {
      window.clearTimeout(timeout)
      document.removeEventListener('visibilitychange', schedule)
    }
  }, [enabled, folderId, noteId, workspaceId])
}
