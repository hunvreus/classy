import { useCallback, useRef } from 'react'
import type { QueryClient } from '@tanstack/react-query'

import type { Note, WorkspaceData } from '@/lib/workspace/types'
import { allocateUniqueEntryName, deriveNoteName } from '@/lib/workspace/names'
import { localEditTime } from '../state/tree-state'
import { queryKeys } from '@/lib/query'

type Entries = Pick<WorkspaceData, 'files' | 'folders' | 'notes'>
type Published = { entries: Entries; noteId: string; title: string; name: string }

function publishEntry(client: QueryClient, workspaceId: string, noteId: string, title: string, updatedAt: string, last: Published | null) {
  const key = queryKeys.workspaceEntries(workspaceId)
  const entries = client.getQueryData<Entries>(key)
  if (!entries) return null

  // Promote on the first edit. The active note keeps the live timestamp and
  // entry.content supplies the checkpoint time. Any tree change rechecks siblings.
  if (last?.entries === entries && last.noteId === noteId && last.title === title) return last

  const index = entries.notes.findIndex(note => note.id === noteId)
  if (index < 0) return null
  const entry = entries.notes[index]
  const siblings = entries.notes
    .filter(note => note.id !== noteId && note.parentFolderId === entry.parentFolderId)
    .map(note => note.name)
    .concat(entries.folders.filter(folder => folder.parentFolderId === entry.parentFolderId).map(folder => folder.name))
  const name = allocateUniqueEntryName(title, siblings)
  const notes = entries.notes.slice()
  notes[index] = { ...entry, name, ...localEditTime(entry, updatedAt) }
  const published = client.setQueryData<Entries>(key, { ...entries, notes })
  return published ? { entries: published, noteId, title, name } : null
}

export function useNotePersistence(queryClient: QueryClient, workspaceId: string | undefined) {
  const last = useRef<Published | null>(null)
  return useCallback((noteId: string, content: string) => {
    if (!workspaceId) return
    const updatedAt = new Date().toISOString()
    const title = deriveNoteName(content)
    last.current = publishEntry(queryClient, workspaceId, noteId, title, updatedAt, last.current)
    const name = last.current?.name ?? title
    queryClient.setQueryData<Note | null>(queryKeys.note(workspaceId, noteId), current =>
      current ? { ...current, content, name, ...localEditTime(current, updatedAt) } : current,
    )
    const session = queryKeys.collabSession(noteId)
    if (queryClient.getQueryState(session)) queryClient.removeQueries({ exact: true, queryKey: session })
  }, [queryClient, workspaceId])
}
