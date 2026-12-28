import type { ImportWarning } from '@classy/contracts/imports'
export type { WorkspaceConfig } from '@classy/contracts/workspace-config'

export type NoteVersionAttributionPayload = {
  version: 1
  complete: boolean
  generatedAt: string
  actors: Array<{
    kind: 'agent' | 'user'
    id: string
  }>
  hunks: Array<{
    actor: { kind: 'agent' | 'user'; id: string } | null
    afterLineCount: number
    afterStartLine: number
    beforeLineCount: number
    beforeStartLine: number
    kind: 'delete' | 'insert' | 'replace'
    preview: {
      after: string
      afterHash: string | null
      before: string
      beforeHash: string | null
      truncated: boolean
    }
  }>
}

export type EventData = Record<string, unknown>
export type AuditMetadata = Record<string, unknown>
export type JobPayload = Record<string, unknown>
export type ExportOptions = {
  includeFiles?: boolean
}
export type ImportOptions = {
  includeAttachments?: boolean
  rewriteLinks?: boolean
}
export type ImportCounts = {
  attachments: number
  folders: number
  linksRewritten: number
  notes: number
  skipped: number
  warnings: number
}
export type ImportAllocationEntry = {
  id: string
  name: string
  parentId: string | null
  parentSourcePath: string
  path: string
  sourcePath: string
}
export type ImportAllocation = {
  attachments: Array<ImportAllocationEntry>
  destinationFolderId: string | null
  folders: Array<ImportAllocationEntry>
  notes: Array<ImportAllocationEntry>
}
export type ImportReport = {
  allocation?: ImportAllocation
  warnings: ImportWarning[]
}
export type NotificationData = Record<string, unknown>
