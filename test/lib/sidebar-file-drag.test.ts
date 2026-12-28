import { describe, expect, it } from 'vitest'

import type {
  FileAsset,
  Folder,
  NoteMetadata,
  ResourcePermissions,
  WorkspaceData,
} from '@/lib/workspace/types'
import {
  buildTreeModel,
  dropDestination,
  canDropIntoFolder,
  canDropIntoRoot,
  canDropIntoTrash,
} from '@/features/workspace/sidebar/tree'

const allowAll: ResourcePermissions = {
  canComment: true,
  canCreateChildren: true,
  canDelete: true,
  canDuplicate: true,
  canEditContent: true,
  canFavorite: true,
  canLock: true,
  canMove: true,
  canRename: true,
  canShare: true,
}

function folder(input: Partial<Folder> & Pick<Folder, 'id'>): Folder {
  return {
    createdAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    deletedBy: null,
    favorite: false,
    name: input.id,
    parentFolderId: null,
    permissions: allowAll,
    updatedAt: '2026-01-01T00:00:00.000Z',
    workspaceId: 'workspace-1',
    ...input,
  }
}

function file(input: Partial<FileAsset> & Pick<FileAsset, 'id'>): FileAsset {
  return {
    createdAt: '2026-01-01T00:00:00.000Z',
    createdByAgentId: null,
    createdByUserId: 'user-1',
    deletedAt: null,
    favorite: false,
    kind: 'video',
    mimeType: 'video/mp4',
    name: `${input.id}.mp4`,
    parentFolderId: null,
    path: `${input.id}.mp4`,
    permissions: allowAll,
    size: 10,
    state: 'ready',
    updatedAt: '2026-01-01T00:00:00.000Z',
    workspaceId: 'workspace-1',
    ...input,
  }
}

function note(input: Partial<NoteMetadata> & Pick<NoteMetadata, 'id'>): NoteMetadata {
  const { id, ...rest } = input

  return {
    createdAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    deletedBy: null,
    favorite: false,
    id,
    locked: false,
    name: `${id}.md`,
    parentFolderId: null,
    permissions: allowAll,
    updatedAt: '2026-01-01T00:00:00.000Z',
    workspaceId: 'workspace-1',
    ...rest,
  }
}

function workspace(files: Array<FileAsset>, folders: Array<Folder>, notes: Array<NoteMetadata> = []): WorkspaceData {
  return {
    files,
    folders,
    notes,
    permissions: {
      canCreateRootEntries: true,
      canManageWorkspace: true,
      canUseTrash: true,
      membershipRole: 'owner',
    },
    workspace: {
      config: {},
      createdAt: '2026-01-01T00:00:00.000Z',
      createdByUserId: 'user-1',
      default: true,
      handle: 'workspace',
      id: 'workspace-1',
      image: null,
      name: 'Workspace',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    workspaces: [],
  }
}

describe('sidebar file drag rules', () => {
  it('allows movable files to drop into writable folders', () => {
    const data = workspace([file({ id: 'clip' })], [folder({ id: 'folder' })])
    const model = buildTreeModel(data)

    expect(canDropIntoFolder({ type: 'file', id: 'clip' }, model, 'folder')).toBe(true)
  })

  it('does not allow dropping a file into its current folder', () => {
    const data = workspace(
      [file({ id: 'clip', parentFolderId: 'folder' })],
      [folder({ id: 'folder' })],
    )
    const model = buildTreeModel(data)

    expect(canDropIntoFolder({ type: 'file', id: 'clip' }, model, 'folder')).toBe(false)
  })

  it('allows files to move back to root and into trash', () => {
    const data = workspace(
      [file({ id: 'clip', parentFolderId: 'folder' })],
      [folder({ id: 'folder' })],
    )
    const model = buildTreeModel(data)
    const item = { type: 'file' as const, id: 'clip' }

    expect(canDropIntoRoot(item, model, data)).toBe(true)
    expect(canDropIntoTrash(item, model)).toBe(true)
  })

  it('drops onto a file by using the target file parent folder', () => {
    const data = workspace(
      [
        file({ id: 'source', parentFolderId: 'folder-1' }),
        file({ id: 'target', parentFolderId: 'folder-2' }),
      ],
      [folder({ id: 'folder-1' }), folder({ id: 'folder-2' })],
    )
    const model = buildTreeModel(data)
    const item = { type: 'file' as const, id: 'source' }
    const target = { type: 'file' as const, id: 'target' }

    expect(dropDestination(item, model, data, target)).toMatchObject({ canMove: true, folderId: 'folder-2' })
  })

  it('does not move when dropping onto an entry in the same folder', () => {
    const data = workspace(
      [file({ id: 'target', parentFolderId: 'folder' })],
      [folder({ id: 'folder' })],
      [note({ id: 'source', parentFolderId: 'folder' })],
    )
    const model = buildTreeModel(data)

    expect(dropDestination(
      { type: 'note', id: 'source' },
      model,
      data,
      { type: 'file', id: 'target' },
    )?.canMove).toBe(false)
  })
})

it('applies folder ancestry checks when dropping onto a file or note row', () => {
  const data = workspace(
    [file({ id: 'target', parentFolderId: 'child' })],
    [folder({ id: 'source' }), folder({ id: 'child', parentFolderId: 'source' })],
    [note({ id: 'other', parentFolderId: 'source' })],
  )
  const model = buildTreeModel(data)
  const item = { type: 'folder', id: 'source' } as const
  expect(dropDestination(item, model, data, { type: 'file', id: 'target' })?.canMove).toBe(false)
  expect(dropDestination(item, model, data, { type: 'note', id: 'other' })?.canMove).toBe(false)
  expect(canDropIntoFolder(item, model, 'child')).toBe(false)
  expect(canDropIntoFolder(item, model, 'source')).toBe(false)
})

it('ignores an entry removed during a drag instead of moving to root', () => {
  const data = workspace([file({ id: 'source', parentFolderId: 'p' })], [folder({ id: 'p' })])
  expect(dropDestination({ type: 'file', id: 'source' }, buildTreeModel(data), data, { type: 'note', id: 'gone' })).toBeUndefined()
})

it('can model deep imports and rejects cyclic destinations', () => {
  const data = workspace([], Array.from({ length: 12000 }, (_, index) =>
    folder({ id: String(index), parentFolderId: index ? String(index - 1) : null })))
  const model = buildTreeModel(data)
  expect(canDropIntoFolder({ type: 'folder', id: '0' }, model, '11999')).toBe(false)
  expect(canDropIntoFolder({ type: 'folder', id: '11999' }, model, '1')).toBe(true)
  const invalid = buildTreeModel(workspace([], [folder({ id: 'a', parentFolderId: 'a' }), folder({ id: 'b' })]))
  expect(canDropIntoFolder({ type: 'folder', id: 'b' }, invalid, 'a')).toBe(false)
})
