import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { folders, notes } from '@/db/app-schema'
import { selectRows } from '@/db/operations'
import { ApiError } from '@/server/api-error'
import type { ResourceType } from '@/server/workspace/permissions'
import {
  presenceList, presenceResult, rewriteResult, stateResult,
  type CollabAgentPresencePayload, type CollabHooks, type CollabInvalidationPayload,
  type CollabRewriteResult, type CollabStateResult, type Rewrite,
} from './protocol'

export type { CollabAgentPresencePayload, CollabInvalidationPayload, Rewrite } from './protocol'

/**
 * Invalidates active collab sockets after a resource permission change.
 * Best-effort by design: permission writes must not depend on collab process availability.
 */
export async function invalidateCollabResourceAccess(input: {
  workspaceId: string
  resourceType: ResourceType
  resourceId: string
  userIds?: string[]
}) {
  const noteIds = await listAffectedNoteIds(input.workspaceId, input.resourceType, input.resourceId)
  if (noteIds.length === 0) {
    return
  }

  await invalidateCollabSockets({
    workspaceId: input.workspaceId,
    noteIds,
    userIds: input.userIds,
  })
}

/**
 * Invalidates active collab sockets after workspace-level access changes.
 */
export async function invalidateCollabWorkspaceAccess(input: {
  workspaceId: string
  userIds?: string[]
}) {
  await invalidateCollabSockets(input)
}

export function invalidateCollabUserAccess(userId: string) {
  // A user can also have access through a link, outside their memberships.
  return invalidateCollabSockets({ userIds: [userId] })
}

type Operation = keyof typeof operations
const operations = {
  checkpoint: 'checkpoint',
  invalidation: 'invalidate',
  ref_rewrite: 'refs',
  state_read: 'state',
  agent_presence: 'presence',
  agent_presence_list: 'presence/list',
}

// Standalone scripts can use the database without a room service. Once a
// service is configured, only an explicit response confirms an inactive room.
function remoteConfigured() {
  // An explicit empty URL opts out of the default loopback address.
  return Boolean(process.env.COLLAB_INTERNAL_URL ?? process.env.COLLAB_INTERNAL_SECRET)
}

async function request<T>(operation: Operation, payload: unknown, result: z.ZodType<T>) {
  try {
    const secret = process.env.COLLAB_INTERNAL_SECRET
    if (!secret?.trim()) throw new Error('Missing COLLAB_INTERNAL_SECRET')
    const base = process.env.COLLAB_INTERNAL_URL ?? 'http://127.0.0.1:1234'
    const response = await fetch(new URL('/internal/' + operations[operation], base), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Collab-Internal-Secret': secret },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12_000),
    })
    if (response.ok) return result.parse(response.status === 204 ? undefined : await response.json())
    console.warn('[collab] internal request failed', { operation, status: response.status })
  } catch (error) {
    console.warn('[collab] internal request failed', { operation, error, unavailable: true })
  }
  throw new ApiError(503, 'Unable to confirm the live document. Retry the change.')
}

let localHooks: CollabHooks | undefined

export function registerCollabHooks(hooks: CollabHooks) {
  localHooks = hooks
}

async function invalidateCollabSockets(payload: CollabInvalidationPayload) {
  if (localHooks) return localHooks.invalidate(payload)
  if (!remoteConfigured()) return
  await request('invalidation', payload, z.object({ ok: z.literal(true) })).catch(() => undefined)
}

// Lock and trash make future flushes ineligible. Unlike socket invalidation,
// the directory change must wait for storage and fail if storage is unavailable.
export async function checkpointCollabNotes(
  workspaceId: string,
  noteIds: string[],
  { closeEditors = false }: { closeEditors?: boolean } = {},
) {
  if (!noteIds.length) return
  try {
    if (localHooks) return await localHooks.checkpoint({ workspaceId, noteIds, closeEditors })
    if (!remoteConfigured()) return
    for (let i = 0; i < noteIds.length; i += 1000) {
      await request('checkpoint', { workspaceId, closeEditors, noteIds: noteIds.slice(i, i + 1000) }, z.undefined())
    }
  } catch (error) {
    if (localHooks) console.warn('[collab] checkpoint failed', { error })
    throw new ApiError(503, 'Could not save live edits. Retry the change.')
  }
}

export async function applyRefRewriteToActiveCollabDoc(input: Rewrite): Promise<CollabRewriteResult> {
  if (localHooks) return { status: await localHooks.rewrite(input) }
  if (!remoteConfigured() || !input.replacements.length) return { status: 'inactive' }
  return request('ref_rewrite', input, rewriteResult)
}

export async function readActiveCollabDocContent(noteId: string, { includeState }: { includeState?: boolean } = {}): Promise<CollabStateResult> {
  if (localHooks) return localHooks.state(noteId, includeState)
  if (!remoteConfigured()) return { status: 'inactive' }
  return request('state_read', { noteId, includeState }, stateResult).catch(() => ({ status: 'inactive' as const }))
}

export async function upsertActiveCollabAgentPresence(payload: CollabAgentPresencePayload) {
  if (localHooks) return localHooks.presence(payload).catch(() => ({ status: 'inactive' as const }))
  if (!remoteConfigured()) return { status: 'inactive' as const }
  return request('agent_presence', payload, presenceResult).catch(() => ({ status: 'inactive' as const }))
}

export async function listActiveCollabAgentPresence(noteId: string): Promise<CollabAgentPresencePayload[]> {
  if (localHooks) return localHooks.agents(noteId).catch(() => [])
  if (!remoteConfigured()) return []
  return request('agent_presence_list', { noteId }, presenceList).then(data => data.presence, () => [])
}

async function listAffectedNoteIds(workspaceId: string, resourceType: ResourceType, resourceId: string) {
  if (resourceType === 'note') {
    return [resourceId]
  }

  const noteRows = await selectRows<{ id: string }>(sql`
    with recursive folder_tree as (
      select id
      from ${folders}
      where ${folders.workspaceId} = ${workspaceId}
        and ${folders.id} = ${resourceId}
      union
      select child.id
      from ${folders} child
      inner join folder_tree on child.parent_folder_id = folder_tree.id
      where child.workspace_id = ${workspaceId}
    )
    select id from ${notes} where workspace_id = ${workspaceId}
      and parent_folder_id in (select id from folder_tree)
  `)

  return noteRows.map((note) => note.id)
}
