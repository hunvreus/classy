import { createEvents } from '@/db/events'
import { invalidateWorkspaceEntries } from '@/server/workspace/events'
import type { ResourceType } from '@/server/workspace/permissions'

type WorkspaceAccessInvalidationEvent = {
  type: 'workspace.access.invalidate'
  userIds?: string[]
  workspaceId: string
}

type ResourceAccessInvalidationEvent = {
  resourceId: string
  resourceType: ResourceType
  type: 'resource.access.invalidate'
  userIds?: string[]
  workspaceId: string
}

export type AccessInvalidationEvent =
  | WorkspaceAccessInvalidationEvent
  | ResourceAccessInvalidationEvent

type WorkspaceAccessInvalidationInput = {
  userIds?: string[]
  workspaceId: string
}

type ResourceAccessInvalidationInput = {
  resourceId: string
  resourceType: ResourceType
  userIds?: string[]
  workspaceId: string
}

const accessEvents = createEvents<AccessInvalidationEvent>({
  channel: 'classy_access_events',
  getKey: (event) => event.workspaceId,
  logger: { warn: (message, context) => console.warn(message, context) },
  parse: parseAccessInvalidationEvent,
})

/**
 * Subscribes to transient permission invalidations for a workspace.
 * Side effects: registers an event listener for the active database runtime.
 */
export function subscribeAccessInvalidations(
  workspaceId: string,
  listener: (event: AccessInvalidationEvent) => void,
) {
  return accessEvents.subscribe(workspaceId, listener)
}

/**
 * Publishes a workspace membership invalidation.
 * Delivery is best-effort; the next API request still enforces permissions authoritatively.
 */
export function publishWorkspaceAccessInvalidation(input: WorkspaceAccessInvalidationInput) {
  invalidateWorkspaceEntries(input.workspaceId)
  accessEvents.publish({
    type: 'workspace.access.invalidate',
    workspaceId: input.workspaceId,
    userIds: normalizeUserIds(input.userIds),
  })
}

/**
 * Publishes a resource share invalidation. Missing userIds means every stream for the workspace reconnects.
 */
export function publishResourceAccessInvalidation(input: ResourceAccessInvalidationInput) {
  accessEvents.publish({
    type: 'resource.access.invalidate',
    resourceId: input.resourceId,
    resourceType: input.resourceType,
    workspaceId: input.workspaceId,
    userIds: normalizeUserIds(input.userIds),
  })
}

export function isAccessInvalidationForUser(event: AccessInvalidationEvent, userId: string) {
  return !event.userIds || event.userIds.includes(userId)
}

function parseAccessInvalidationEvent(payload: unknown): AccessInvalidationEvent | null {
  if (!payload || typeof payload !== 'object') {
    return null
  }

  const event = payload as Partial<AccessInvalidationEvent>
  if (typeof event.workspaceId !== 'string') {
    return null
  }

  if (event.userIds !== undefined && !isStringArray(event.userIds)) {
    return null
  }

  if (event.type === 'workspace.access.invalidate') {
    return {
      type: event.type,
      workspaceId: event.workspaceId,
      userIds: normalizeUserIds(event.userIds),
    }
  }

  if (
    event.type === 'resource.access.invalidate'
    && typeof event.resourceId === 'string'
    && (event.resourceType === 'note' || event.resourceType === 'folder')
  ) {
    return {
      type: event.type,
      resourceId: event.resourceId,
      resourceType: event.resourceType,
      workspaceId: event.workspaceId,
      userIds: normalizeUserIds(event.userIds),
    }
  }

  return null
}

function normalizeUserIds(userIds: string[] | undefined) {
  if (!userIds || userIds.length === 0) {
    return undefined
  }

  return [...new Set(userIds)]
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}
