import { publishAgentNoteEvent } from '@/server/agents/events'
import { recentMemberViews } from '@/server/workspace/note-views'
import {connectionDisplayName} from '@/server/agents/display-name'
import { and, desc, eq } from 'drizzle-orm'

import type { WorkspaceUser } from '@/lib/workspace/types'
import type { WorkspaceEvent } from '@/lib/workspace/events'
import { db } from '@/db'
import { agents, events, type EventData } from '@/db/app-schema'
import { user } from '@/db/auth-schema'
import { desktopActorName, type ActorRef } from '@/server/actors'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import { assertResourceWorkspace } from '@/server/workspace/metadata'
import { loadSharedResourceProjectionForUser, type SharedResourceProjection } from '@/server/workspace/projection'
import { requireNotePermission } from '@/server/workspace/permissions'

type EventType =
  | 'note.created'
  | 'note.renamed'
  | 'note.moved'
  | 'note.locked'
  | 'note.unlocked'
  | 'note.trashed'
  | 'note.restored'
  | 'note.duplicated'
  | 'share.created'
  | 'share.updated'
  | 'share.removed'
  | 'ref.rewritten'
  | 'ref.rewrite_conflict'

export type ActivityEvent = {
  id: string
  workspaceId: string
  type: EventType
  resourceType: string | null
  resourceId: string | null
  parentResourceType: string | null
  parentResourceId: string | null
  data: EventData
  createdAt: string
  actor: WorkspaceUser | null
}

type ResourceRef = {
  id: string
  type: string
}

type RecordEventInput = {
  actor?: ActorRef | null
  data?: EventData
  parentResource?: ResourceRef | null
  resource?: ResourceRef | null
  type: EventType
  workspaceId: string
}

type BroadcastMapper = (event: typeof events.$inferSelect) => WorkspaceEvent | null

const broadcastByEventType: Partial<Record<EventType, BroadcastMapper>> = Object.fromEntries(
  [
    'note.created',
    'note.renamed',
    'note.moved',
    'note.locked',
    'note.unlocked',
    'note.trashed',
    'note.restored',
    'note.duplicated',
    'share.created',
    'share.updated',
    'share.removed',
    'ref.rewritten',
    'ref.rewrite_conflict',
  ].map((type) => [
    type,
    (event: typeof events.$inferSelect) =>
      event.resourceType === 'note' && event.resourceId
        ? {
            type: 'activity.invalidate' as const,
            noteId: event.resourceId,
            workspaceId: event.workspaceId,
          }
        : {
            type: 'activity.invalidate' as const,
            workspaceId: event.workspaceId,
          },
  ]),
) as Partial<Record<EventType, BroadcastMapper>>

export function eventRow(input: RecordEventInput) {
  const actor = input.actor ?? null
  return {
    id: crypto.randomUUID(),
    workspaceId: input.workspaceId,
    actorKind: actor?.kind === 'user' && actor.desktop ? 'desktop' : actor?.kind ?? null,
    actorUserId: actor?.kind === 'user' ? actor.userId : null,
    actorAgentId: actor?.kind === 'agent' ? actor.agentId : null,
    type: input.type,
    resourceType: input.resource?.type ?? null,
    resourceId: input.resource?.id ?? null,
    parentResourceType: input.parentResource?.type ?? null,
    parentResourceId: input.parentResource?.id ?? null,
    data: input.data ?? {},
    createdAt: new Date().toISOString(),
  }
}

// Only publish to listeners after the durable record is committed.
export async function recordEvent(input: RecordEventInput) {
  const row = eventRow(input)
  await db.insert(events).values(row)

  if (input.resource?.type === 'note') {
    const noteId = input.resource.id
    const workspaceId = input.workspaceId
    if (input.type === 'note.locked' || input.type === 'note.unlocked') {
      publishAgentNoteEvent({ noteId, workspaceId, type: 'note.locked', data: { locked: input.type === 'note.locked' } })
    } else if (input.type === 'note.trashed') {
      publishAgentNoteEvent({ noteId, workspaceId, type: 'note.deleted' })
    }
  }

  const broadcast = broadcastByEventType[input.type]?.(row)
  if (broadcast) {
    publishWorkspaceEvent(broadcast)
  }

  return row
}

/**
 * Lists durable activity events for one note. Requires view access on that note.
 */
export async function listNoteEventsForUser(userId: string, workspaceId: string, noteId: string): Promise<Array<ActivityEvent>> {
  return (await listNoteActivityForUser(userId, workspaceId, noteId, false)).events
}

export async function listNoteActivityForUser(userId: string, workspaceId: string, noteId: string, includeViews = true) {
  const { note, role } = await requireNotePermission(userId, noteId, 'view')
  assertResourceWorkspace(note.workspaceId, workspaceId, 'Note not found')

  const rows = await db
    .select({
      event: events,
      actor: {
        id: user.id,
        name: user.name,
        handle: user.handle,
        email: user.email,
        image: user.image,
      },
      agent: {
        id: agents.id,
        name: connectionDisplayName,
      },
    })
    .from(events)
    .leftJoin(user, eq(user.id, events.actorUserId))
    .leftJoin(agents, eq(agents.id, events.actorAgentId))
    .where(and(
      eq(events.workspaceId, workspaceId),
      eq(events.resourceType, 'note'),
      eq(events.resourceId, noteId),
    ))
    .orderBy(desc(events.createdAt))
    .limit(100)

  const projection = role
    ? null
    : await loadSharedResourceProjectionForUser(userId, workspaceId)

  const items = rows.map(({ event, actor, agent }) => projectActivityEvent({
    id: event.id,
    workspaceId: event.workspaceId,
    type: event.type as EventType,
    resourceType: event.resourceType,
    resourceId: event.resourceId,
    parentResourceType: event.parentResourceType,
    parentResourceId: event.parentResourceId,
    data: event.data,
    createdAt: event.createdAt,
    actor: formatActivityActor(event, actor, agent),
  }, projection))
  const viewers = role && includeViews ? await recentMemberViews(workspaceId, noteId, userId) : []
  return { events: items, viewers }
}

function formatActivityActor(
  event: typeof events.$inferSelect,
  actor: Pick<WorkspaceUser, 'email' | 'handle' | 'id' | 'image' | 'name'> | null,
  agent: { id: string | null; name: string | null } | null,
): WorkspaceUser | null {
  if (event.actorKind === 'agent' && agent?.id) {
    return {
      id: agent.id,
      name: agent.name,
      handle: null,
      email: null,
      image: null,
      kind: 'agent',
    }
  }

  if (actor?.id) {
    return {
      ...actor,
      name: event.actorKind === 'desktop' ? desktopActorName(actor.name) : actor.name,
      email: null,
      kind: 'user',
    }
  }

  return null
}

function projectActivityEvent(event: ActivityEvent, projection: SharedResourceProjection | null): ActivityEvent {
  if (!projection) {
    return event
  }

  const parentVisible = isProjectedResourceVisible(event.parentResourceType, event.parentResourceId, projection)

  return {
    ...event,
    parentResourceType: parentVisible ? event.parentResourceType : null,
    parentResourceId: parentVisible ? event.parentResourceId : null,
    data: projectActivityData(event.type, event.data, projection),
  }
}

function isProjectedResourceVisible(
  resourceType: string | null,
  resourceId: string | null,
  projection: SharedResourceProjection,
) {
  if (!resourceType || !resourceId) {
    return false
  }

  if (resourceType === 'folder') {
    return projection.visibleFolderIds.has(resourceId)
  }

  if (resourceType === 'note') {
    return projection.visibleNoteIds.has(resourceId)
  }

  if (resourceType === 'file') {
    return projection.visibleFileIds.has(resourceId)
  }

  return false
}

function projectActivityData(type: EventType, data: EventData, projection: SharedResourceProjection): EventData {
  const projected: EventData = {}
  const allowedKeys = activityDataKeysByEventType[type] ?? []

  for (const key of allowedKeys) {
    if (key in data) {
      projected[key] = data[key]
    }
  }

  copyVisibleFolderId(data, projected, 'parentFolderId', projection)
  copyVisibleFolderId(data, projected, 'oldParentFolderId', projection)

  return projected
}

function copyVisibleFolderId(
  source: EventData,
  target: EventData,
  key: 'oldParentFolderId' | 'parentFolderId',
  projection: SharedResourceProjection,
) {
  const value = source[key]
  if (typeof value === 'string' && projection.visibleFolderIds.has(value)) {
    target[key] = value
  }
}

const activityDataKeysByEventType: Partial<Record<EventType, Array<string>>> = {
  'note.created': ['name', 'sourceName'],
  'note.renamed': ['name', 'oldName'],
  'note.moved': ['name', 'oldName'],
  'note.locked': ['name', 'locked'],
  'note.unlocked': ['name', 'locked'],
  'note.trashed': ['name'],
  'note.restored': ['name', 'oldName'],
  'note.duplicated': ['name', 'copyName'],
  'share.created': ['accessLevel', 'granteeType', 'previousAccessLevel', 'resourceName'],
  'share.updated': ['accessLevel', 'granteeType', 'previousAccessLevel', 'resourceName'],
  'share.removed': ['accessLevel', 'granteeType', 'previousAccessLevel', 'resourceName'],
  'ref.rewritten': ['reason'],
  'ref.rewrite_conflict': ['reason', 'cause'],
}
