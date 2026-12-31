import type { AllowedFileCategories } from '@/lib/workspace/file-types'

export type ResourcePermissions = {
  canFavorite: boolean
  canComment: boolean
  canEditContent: boolean
  canRename: boolean
  canCreateChildren: boolean
  canDuplicate: boolean
  canMove: boolean
  canDelete: boolean
  canShare: boolean
  canLock: boolean
}

export type Folder = {
  id: string
  workspaceId: string
  name: string
  favorite: boolean
  permissions: ResourcePermissions
  parentFolderId: string | null
  deletedAt: string | null
  deletedBy: string | null
  createdAt: string
  updatedAt: string
}

export type NoteMetadata = {
  // Present only while the client displays an optimistic edit time.
  serverUpdatedAt?: string
  id: string
  workspaceId: string
  name: string
  locked: boolean
  favorite: boolean
  permissions: ResourcePermissions
  parentFolderId: string | null
  deletedAt: string | null
  deletedBy: string | null
  deletedByName?: string | null
  createdAt: string
  updatedAt: string
}

export type Note = NoteMetadata & {
  content: string
}

export type FileAsset = {
  id: string
  workspaceId: string
  parentFolderId: string | null
  name: string
  path: string
  kind: 'image' | 'document' | 'audio' | 'video'
  mimeType: string
  size: number
  state: 'reserved' | 'uploading' | 'ready' | 'failed' | 'deleted'
  favorite: boolean
  permissions: ResourcePermissions
  createdByUserId: string | null
  createdByAgentId: string | null
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

export type TrashItem = {
  deletedAt: string
  id: string
  kind: 'file' | 'folder' | 'note'
  name: string
  path: string
  preview: string
}

export type NoteHistoryVersion = {
  id: string
  noteId: string
  number: number
  name: string
  content: string
  actors: Array<WorkspaceUser>
  attribution: NoteVersionAttribution | null
  trigger: string
  createdAt: string
  current: boolean
}

type NoteVersionAttribution = {
  version: 1
  complete: boolean
  generatedAt: string
  actors: Array<{ kind: 'agent' | 'user'; id: string }>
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

export type WorkspaceData = {
  workspace: {
    id: string
    createdByUserId: string
    handle: string
    name: string
    image: string | null
    config: {
      files?: {
        allowed?: Partial<AllowedFileCategories>
      }
      links?: {
        path?: 'absolute' | 'relative' | 'shortest'
        syntax?: 'markdown' | 'wikilink'
      }
    }
    default: boolean
    createdAt: string
    updatedAt: string
  }
  permissions: {
    membershipRole: 'owner' | 'admin' | 'member' | null
    canCreateRootEntries: boolean
    canManageWorkspace: boolean
    canUseTrash: boolean
  }
  folders: Array<Folder>
  files: Array<FileAsset>
  notes: Array<NoteMetadata>
}

export type WorkspaceMetadata = Omit<WorkspaceData, 'folders' | 'files' | 'notes'>

export type WorkspaceSummary = {
  id: string
  createdByUserId: string
  accessKind: 'member' | 'shared'
  role: 'owner' | 'admin' | 'member' | null
  handle: string
  name: string
  image: string | null
  default: boolean
  createdAt: string
  updatedAt: string
}

export type EntryTarget =
  | { type: 'file'; id: string }
  | { type: 'folder'; id: string }
  | { type: 'note'; id: string }

export type WorkspaceUser = {
  id: string
  name: string | null
  handle: string | null
  email: string | null
  image: string | null
  kind?: 'user' | 'agent'
}

export type CommentMessage = {
  clientId?: string
  id: string
  threadId: string
  body: string
  createdAt: string
  updatedAt: string
  canManage: boolean
  user: WorkspaceUser
}

export type CommentThread = {
  clientId?: string
  id: string
  noteId: string
  anchorStart: string
  anchorEnd: string
  createdText: string
  resolvedAt: string | null
  resolvedByUserId: string | null
  resolvedBy: WorkspaceUser | null
  createdAt: string
  updatedAt: string
  createdBy: WorkspaceUser
  messages: Array<CommentMessage>
}

export type CommentDraft = {
  anchorStart: string
  anchorEnd: string
  selectedText: string
}

export type ResolvedCommentAnchor = {
  threadId: string
  from: number
  to: number
  text: string
}
