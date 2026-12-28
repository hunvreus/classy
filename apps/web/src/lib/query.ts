import { QueryClient } from '@tanstack/react-query'

export const NOTE_QUERY_STALE_TIME_MS = 2 * 60 * 1000

const searchKeys = (workspaceId: string) => ['workspaceSearch', workspaceId] as const
const noteEventsPrefix = ['noteEvents'] as const

export const queryKeys = {
  noteViewPreference: () => ['noteViewPreference'] as const,
  allNoteEvents: () => noteEventsPrefix,
  personalAgents: () => ['personalAgents'] as const,
  collabSession: (noteId: string) => ['collabSession', noteId] as const,
  note: (workspaceId: string, noteId: string) => ['note', workspaceId, noteId] as const,
  noteComments: (workspaceId: string, noteId: string) => ['noteComments', workspaceId, noteId] as const,
  noteEvents: (workspaceId: string, noteId: string) => [...noteEventsPrefix, workspaceId, noteId] as const,
  noteHistory: (workspaceId: string, noteId: string) => ['noteHistory', workspaceId, noteId] as const,
  noteRefs: (workspaceId: string, noteId: string) => ['noteRefs', workspaceId, noteId] as const,
  fileRefs: (workspaceId: string, fileId: string) => ['fileRefs', workspaceId, fileId] as const,
  notifications: () => ['notifications'] as const,
  profile: () => ['profile'] as const,
  workspaceImports: (workspaceId: string) => ['workspaceImports', workspaceId] as const,
  userExports: () => ['userExports'] as const,
  searches: searchKeys,
  search: (workspaceId: string, query: string) => [...searchKeys(workspaceId), query] as const,
  share: (workspaceId: string, resourceType: string, resourceId: string) =>
    ['share', workspaceId, resourceType, resourceId] as const,
  trash: (workspaceId: string | null) => ['workspaceTrash', workspaceId] as const,
  workspaceEntries: (workspaceId: string) => ['workspaceEntries', workspaceId] as const,
  workspaceSettings: (workspaceId: string) => ['workspaceSettings', workspaceId] as const,
  workspaceView: (workspaceId: string) => ['workspaceView', workspaceId] as const,
  workspaces: () => ['workspaces'] as const,
}

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        refetchOnWindowFocus: false,
        retry: 1,
        staleTime: 30_000,
      },
    },
  })
}
