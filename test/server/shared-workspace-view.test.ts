import { describe, expect, it } from 'vitest'

import {
  buildSharedWorkspaceTree,
  canDuplicateSharedNote,
  resolveSharedResourceAccess,
} from '@/server/workspace/shared-view'

type TestFolder = {
  id: string
  name: string
  parentFolderId: string | null
}

type TestNote = {
  id: string
  name: string
  parentFolderId: string | null
}

const folders: Array<TestFolder> = [
  { id: 'folder-1', name: 'Folder 1', parentFolderId: null },
  { id: 'folder-2', name: 'Folder 2', parentFolderId: null },
  { id: 'folder-3', name: 'Folder 3', parentFolderId: 'folder-2' },
  { id: 'folder-4', name: 'Folder 4', parentFolderId: 'folder-3' },
]

const notes: Array<TestNote> = [
  { id: 'note-1', name: 'Note 1', parentFolderId: 'folder-1' },
  { id: 'note-2', name: 'Note 2', parentFolderId: 'folder-3' },
  { id: 'note-3', name: 'Note 3', parentFolderId: 'folder-1' },
  { id: 'note-4', name: 'Note 4', parentFolderId: 'folder-4' },
]

describe('buildSharedWorkspaceTree', () => {
  it('shows directly shared notes at the root without leaking parent folders', () => {
    const view = buildSharedWorkspaceTree({
      shares: [
        { resourceType: 'note', resourceId: 'note-1' },
        { resourceType: 'note', resourceId: 'note-2' },
      ],
      folders,
      notes,
    })

    expect(view.folders).toEqual([])
    expect(view.notes).toEqual([
      { id: 'note-1', name: 'Note 1', parentFolderId: null },
      { id: 'note-2', name: 'Note 2', parentFolderId: null },
    ])
  })

  it('shows a directly shared nested folder as a root folder with descendants', () => {
    const view = buildSharedWorkspaceTree({
      shares: [{ resourceType: 'folder', resourceId: 'folder-3' }],
      folders,
      notes,
    })

    expect(view.folders).toEqual([
      { id: 'folder-3', name: 'Folder 3', parentFolderId: null },
      { id: 'folder-4', name: 'Folder 4', parentFolderId: 'folder-3' },
    ])
    expect(view.notes).toEqual([
      { id: 'note-2', name: 'Note 2', parentFolderId: 'folder-3' },
      { id: 'note-4', name: 'Note 4', parentFolderId: 'folder-4' },
    ])
  })

  it('collapses overlapping folder and note shares under the folder grant', () => {
    const view = buildSharedWorkspaceTree({
      shares: [
        { resourceType: 'folder', resourceId: 'folder-1' },
        { resourceType: 'note', resourceId: 'note-1' },
      ],
      folders,
      notes,
    })

    expect(view.folders).toEqual([
      { id: 'folder-1', name: 'Folder 1', parentFolderId: null },
    ])
    expect(view.notes).toEqual([
      { id: 'note-1', name: 'Note 1', parentFolderId: 'folder-1' },
      { id: 'note-3', name: 'Note 3', parentFolderId: 'folder-1' },
    ])
  })

  it('keeps nested folder shares inside a broader shared folder subtree', () => {
    const view = buildSharedWorkspaceTree({
      shares: [
        { resourceType: 'folder', resourceId: 'folder-2' },
        { resourceType: 'folder', resourceId: 'folder-3' },
      ],
      folders,
      notes,
    })

    expect(view.folders).toEqual([
      { id: 'folder-2', name: 'Folder 2', parentFolderId: null },
      { id: 'folder-3', name: 'Folder 3', parentFolderId: 'folder-2' },
      { id: 'folder-4', name: 'Folder 4', parentFolderId: 'folder-3' },
    ])
    expect(view.notes).toEqual([
      { id: 'note-2', name: 'Note 2', parentFolderId: 'folder-3' },
      { id: 'note-4', name: 'Note 4', parentFolderId: 'folder-4' },
    ])
  })

  it('ignores stale or unsupported share rows', () => {
    const view = buildSharedWorkspaceTree({
      shares: [
        { resourceType: 'note', resourceId: 'missing-note' },
        { resourceType: 'folder', resourceId: 'missing-folder' },
        { resourceType: 'workspace', resourceId: 'workspace-1' },
      ],
      folders,
      notes,
    })

    expect(view.folders).toEqual([])
    expect(view.notes).toEqual([])
  })
})

describe('resolveSharedResourceAccess', () => {
  it('uses the strongest access from direct and ancestor folder shares', () => {
    const shares = [
      { resourceType: 'folder', resourceId: 'folder-2', accessLevel: 'view' },
      { resourceType: 'folder', resourceId: 'folder-3', accessLevel: 'edit' },
      { resourceType: 'note', resourceId: 'note-2', accessLevel: 'comment' },
    ]

    expect(resolveSharedResourceAccess('note-2', 'note', shares, folders, notes)).toBe('edit')
    expect(resolveSharedResourceAccess('note-4', 'note', shares, folders, notes)).toBe('edit')
    expect(resolveSharedResourceAccess('folder-4', 'folder', shares, folders, notes)).toBe('edit')
    expect(resolveSharedResourceAccess('note-1', 'note', shares, folders, notes)).toBeNull()
  })
})

describe('canDuplicateSharedNote', () => {
  it('requires edit access on both the note and its parent folder', () => {
    const note = { id: 'note-2', parentFolderId: 'folder-3' }

    expect(
      canDuplicateSharedNote(
        note,
        'edit',
        [{ resourceType: 'note', resourceId: 'note-2', accessLevel: 'edit' }],
        folders,
        notes,
      ),
    ).toBe(false)

    expect(
      canDuplicateSharedNote(
        note,
        'edit',
        [{ resourceType: 'folder', resourceId: 'folder-3', accessLevel: 'edit' }],
        folders,
        notes,
      ),
    ).toBe(true)

    expect(
      canDuplicateSharedNote(
        note,
        'comment',
        [{ resourceType: 'folder', resourceId: 'folder-3', accessLevel: 'edit' }],
        folders,
        notes,
      ),
    ).toBe(false)
  })
})
