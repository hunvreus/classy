import { createContext, useLayoutEffect, useMemo } from 'react'
import type { WriterScope } from '@/lib/collab/writer'

export const RecentWriters = createContext<WriterScope | null>(null)

// Keep the scope independent of the editor bundle. Sidebar selection unmounts
// the editor before the router commits the next note.
export function useRecentWriters(userId: string, workspaceId: string, inNote: boolean) {
  const scope = useMemo<WriterScope>(() => ({ active: false, entries: new Map() }), [userId, workspaceId, inNote])
  useLayoutEffect(() => {
    scope.active = inNote
    return () => {
      scope.active = false
      for (const entry of scope.entries.values()) entry.close()
    }
  }, [scope, inNote])
  return scope
}
