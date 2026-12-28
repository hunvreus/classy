import { noteShortestAliases } from '@classy/contracts/workspace-links'
import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import { run, selectRows } from '@/db/operations'
import { ApiError } from '@/server/api'
import { recordEvent } from '@/server/events/service'
import { reindexNoteRefs, reconcileTargetRefs } from '@/server/refs/service'
import { createNoteForWorkspace } from '@/server/workspace/entry'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import { requireFolderAccess, requireNoteAccess } from '@/server/workspace/permissions'
import type { newMarkdown, Revision } from '@classy/contracts/drive'
import { digest } from './room'
import { noteStamp, requireInTree, requireTreeGrant, type TreeDevice } from './tree'

type NewNote = z.infer<typeof newMarkdown>

function creationFingerprint(input: NewNote, text = input.text) {
  return digest(JSON.stringify([input.op, input.parent, input.path, text]))
}

export async function createTreeNote(
  device: TreeDevice,
  input: NewNote,
  firstRevision?: (file: string) => Promise<Revision>,
) {
  const created = await publish(device, input, !!firstRevision)
  const { id } = created
  if (!firstRevision) return { id }
  // The local file may have changed after losing the create response. Only
  // accept a base that matches the original operation byte for byte.
  const first = await firstRevision(id)
  if (first.deleted || await creationFingerprint(input, first.text) !== created.fingerprint) {
    throw new ApiError(409, 'Creation base changed')
  }
  const updated = await noteStamp(id, first.text)
  return { id, updated, hash: await digest(first.text), size: new TextEncoder().encode(first.text).length }
}

async function publish(device: TreeDevice, input: NewNote, recover: boolean) {
  const { scopes, userId } = device
  const [type, workspaceId] = scopes.split(':')
  if (type !== 'tree') throw new ApiError(403, 'Folder token required')
  const parentFolderId = input.parent
  await requireInTree(userId, scopes, { workspaceId, parentFolderId })
  if (parentFolderId) {
    const access = await requireFolderAccess(userId, parentFolderId, 'edit')
    if (access.workspace.id !== workspaceId) throw new ApiError(403, 'Outside sync folder')
  }
  const fingerprint = await creationFingerprint(input)
  async function replay() {
    const [row] = await selectRows<{ fingerprint: string, note_id: string }>(sql`
      select fingerprint, note_id from sync_creates where device = ${device.id} and operation = ${input.op}
    `)
    if (!row) return
    if (!recover && row.fingerprint !== fingerprint) throw new ApiError(409, 'Operation reused with different data')
    const { note } = await requireNoteAccess(userId, row.note_id, 'edit')
    await requireInTree(userId, scopes, note)
    if (note.parentFolderId !== parentFolderId || note.name !== input.path.slice(0, -3)) {
      throw new ApiError(409, 'The created note moved or was renamed')
    }
    return { id: note.id, fingerprint: row.fingerprint }
  }
  const prior = await replay()
  if (prior) return prior

  const actor = {kind:'user' as const,userId,desktop:true}
  const note = await createNoteForWorkspace(workspaceId, parentFolderId, input.text, actor, 'create', {
    name: input.path.slice(0, -3),
    async reserve(tx, noteId) {
      await requireTreeGrant(tx, device, parentFolderId)
      await run(tx, sql`insert into sync_creates(device, operation, fingerprint, note_id)
        values (${device.id}, ${input.op}, ${fingerprint}, ${noteId})`)
    },
  }).catch(async error => {
    const concurrent = await replay()
    if (concurrent) return concurrent
    throw error
  })
  if (!('name' in note)) return note
  await reindexNoteRefs(note)
  await reconcileTargetRefs({ actor, aliases: noteShortestAliases(note.name), workspaceId })
  await recordEvent({
    actor, type: 'note.created', workspaceId, resource: { type: 'note', id: note.id },
    parentResource: parentFolderId ? { type: 'folder', id: parentFolderId } : null,
    data: { name: note.name, parentFolderId },
  })
  publishWorkspaceEvent({ type: 'entries.invalidate', workspaceId })
  return { id: note.id, fingerprint }
}
