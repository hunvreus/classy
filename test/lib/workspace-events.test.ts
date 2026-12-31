import { QueryClient } from '@tanstack/react-query'
import { expect, it } from 'vitest'

import { applyWorkspaceEvent } from '@/features/workspace/state/use-tree'
import { queryKeys } from '@/lib/query'

it('keeps note content caches valid for broad entry invalidations', () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData(queryKeys.note('workspace-1', 'note-1'), { id: 'note-1' })
  queryClient.setQueryData(queryKeys.note('workspace-2', 'note-2'), { id: 'note-2' })
  queryClient.setQueryData(queryKeys.workspaceEntries('workspace-1'), { files: [], folders: [], notes: [] })
  queryClient.setQueryData(queryKeys.trash('workspace-1'), [])
  queryClient.setQueryData(queryKeys.noteRefs('workspace-1', 'note-1'), [])

  applyWorkspaceEvent(queryClient, 'workspace-1', JSON.stringify({
    type: 'entries.invalidate',
    workspaceId: 'workspace-1',
  }))

  expect(queryClient.getQueryState(queryKeys.workspaceEntries('workspace-1'))?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(queryKeys.trash('workspace-1'))?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(queryKeys.noteRefs('workspace-1', 'note-1'))?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(queryKeys.note('workspace-1', 'note-1'))?.isInvalidated).toBe(false)
  expect(queryClient.getQueryState(queryKeys.note('workspace-2', 'note-2'))?.isInvalidated).toBe(false)
})

it('invalidates the changed note for targeted entry invalidations', () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData(queryKeys.note('workspace-1', 'note-1'), { id: 'note-1' })
  queryClient.setQueryData(queryKeys.note('workspace-1', 'note-2'), { id: 'note-2' })
  queryClient.setQueryData(queryKeys.note('workspace-2', 'note-1'), { id: 'note-1' })
  queryClient.setQueryData(queryKeys.collabSession('note-1'), { initialState: 'stale' })
  queryClient.setQueryData(queryKeys.collabSession('note-2'), { initialState: 'current' })
  queryClient.setQueryData(queryKeys.noteHistory('workspace-1', 'note-1'), [])
  queryClient.setQueryData(queryKeys.noteHistory('workspace-1', 'note-2'), [])
  queryClient.setQueryData(queryKeys.workspaceEntries('workspace-1'), { files: [], folders: [], notes: [] })

  applyWorkspaceEvent(queryClient, 'workspace-1', JSON.stringify({
    type: 'entries.invalidate',
    noteId: 'note-1',
    workspaceId: 'workspace-1',
  }))

  expect(queryClient.getQueryState(queryKeys.workspaceEntries('workspace-1'))?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(queryKeys.note('workspace-1', 'note-1'))?.isInvalidated).toBe(true)
  expect(queryClient.getQueryData(queryKeys.collabSession('note-1'))).toBeUndefined()
  expect(queryClient.getQueryData(queryKeys.collabSession('note-2'))).toEqual({ initialState: 'current' })
  expect(queryClient.getQueryState(queryKeys.noteHistory('workspace-1', 'note-1'))?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(queryKeys.noteHistory('workspace-1', 'note-2'))?.isInvalidated).toBe(false)
  expect(queryClient.getQueryState(queryKeys.note('workspace-1', 'note-2'))?.isInvalidated).toBe(false)
  expect(queryClient.getQueryState(queryKeys.note('workspace-2', 'note-1'))?.isInvalidated).toBe(false)
})

it('invalidates note history and events for targeted activity updates', () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData(queryKeys.noteHistory('workspace-1', 'note-1'), [])
  queryClient.setQueryData(queryKeys.noteEvents('workspace-1', 'note-1'), [])
  queryClient.setQueryData(queryKeys.noteHistory('workspace-1', 'note-2'), [])

  applyWorkspaceEvent(queryClient, 'workspace-1', JSON.stringify({
    type: 'activity.invalidate',
    noteId: 'note-1',
    workspaceId: 'workspace-1',
  }))

  expect(queryClient.getQueryState(queryKeys.noteHistory('workspace-1', 'note-1'))?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(queryKeys.noteEvents('workspace-1', 'note-1'))?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(queryKeys.noteHistory('workspace-1', 'note-2'))?.isInvalidated).toBe(false)
})

it('refreshes file backlinks only in the workspace with edited references', () => {
  const client = new QueryClient()
  const current = queryKeys.fileRefs('w1', 'file')
  const other = queryKeys.fileRefs('w2', 'file')
  client.setQueryData(current, [])
  client.setQueryData(other, [])
  applyWorkspaceEvent(client, 'w1', JSON.stringify({
    type: 'refs.invalidate', workspaceId: 'w1', noteIds: ['note'],
  }))
  expect(client.getQueryState(current)?.isInvalidated).toBe(true)
  expect(client.getQueryState(other)?.isInvalidated).toBe(false)
})

it('expires only the affected workspace searches after remote entry changes', () => {
  const client = new QueryClient()
  const affected = queryKeys.search('w', 'plan')
  const other = queryKeys.search('other', 'plan')
  client.setQueryData(affected, [])
  client.setQueryData(other, [])
  applyWorkspaceEvent(client, 'w', JSON.stringify({ type: 'entries.invalidate', workspaceId: 'w' }))
  expect(client.getQueryState(affected)?.isInvalidated).toBe(true)
  expect(client.getQueryState(other)?.isInvalidated).toBe(false)
})

it('applies a body checkpoint locally without refetching the tree or replacing live text', () => {
  const client = new QueryClient()
  const entries = queryKeys.workspaceEntries('w')
  const note = queryKeys.note('w', 'one')
  const stamp = '2026-01-02T00:00:00.000Z'
  client.setQueryData(entries, { notes: [{ id: 'one', updatedAt: '2026-01-01' }, { id: 'two' }] })
  client.setQueryData(note, { content: 'live' })
  const stale = [queryKeys.noteHistory('w', 'one'), queryKeys.search('w', 'term')]
  const fresh = [entries, note, queryKeys.note('w', 'two'), queryKeys.noteRefs('w', 'one'), queryKeys.trash('w')]
  for (const key of [...stale, ...fresh.slice(2)]) client.setQueryData(key, [])
  for (const updatedAt of [stamp, '2026-01-01']) {
    applyWorkspaceEvent(client, 'w', JSON.stringify({ type: 'entry.content', workspaceId: 'w', noteId: 'one', updatedAt }), 'one')
  }
  expect(client.getQueryData(entries)).toEqual({ notes: [{ id: 'one', updatedAt: stamp }, { id: 'two' }] })
  expect(client.getQueryData(note)).toEqual({ content: 'live' })
  for (const key of fresh) expect(client.getQueryState(key)?.isInvalidated).toBe(false)
  for (const key of stale) expect(client.getQueryState(key)?.isInvalidated).toBe(true)
})

it('replaces client display time with the first newer server checkpoint', () => {
  const client = new QueryClient()
  const entries = queryKeys.workspaceEntries('w')
  const note = { id: 'one', updatedAt: '2099-01-01', serverUpdatedAt: '2026-01-01' }
  client.setQueryData(entries, { notes: [note] })
  const checkpoint = (updatedAt: string) => applyWorkspaceEvent(client, 'w', JSON.stringify({
    type: 'entry.content', workspaceId: 'w', noteId: note.id, updatedAt,
  }), note.id)
  checkpoint('2025-01-01')
  expect(client.getQueryData(entries)).toEqual({ notes: [note] })
  checkpoint('2026-01-02')
  expect(client.getQueryData(entries)).toEqual({ notes: [{ id: note.id, updatedAt: '2026-01-02' }] })
})
