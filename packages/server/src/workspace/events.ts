import { parseWorkspaceEvent, type WorkspaceEvent } from '@/lib/workspace/events'
import { publishAgentNoteEvent } from '@/server/agents/events'
import { createEvents } from '@/db/events'

const workspaceEvents = createEvents<WorkspaceEvent>({
  channel: 'classy_workspace_events',
  getKey: (event) => event.workspaceId,
  logger: { warn: (message, context) => console.warn(message, context) },
  notifyEvent: compactWorkspaceEventForNotify,
  parse: parseWorkspaceEventPayload,
})

/**
 * Subscribes to workspace events for one workspace.
 * Side effects: registers a local listener and starts the event listener on demand.
 */
export function subscribeWorkspaceEvents(workspaceId: string, listener: (event: WorkspaceEvent) => void) {
  return workspaceEvents.subscribe(workspaceId, listener)
}

/**
 * Emits a workspace event locally and to other app/collab processes through the configured event transport.
 * Side effects: invokes active local SSE listeners and publishes to the event transport.
 */
export function publishWorkspaceEvent(event: WorkspaceEvent, agentId?: string) {
  if (event.type === 'comments.invalidate' && event.noteId) {
    publishAgentNoteEvent({
      noteId: event.noteId, workspaceId: event.workspaceId, type: 'comments.changed',
      data: agentId ? { agentId } : {},
    })
  }
  workspaceEvents.publish(compactWorkspaceEventForNotify(event))
}

// Drive cursors include device access, role, handle and workspace settings.
// Re-evaluate subscriptions even when no file bytes changed.
export function invalidateWorkspaceEntries(workspaceId: string) {
  publishWorkspaceEvent({ type: 'entries.invalidate', workspaceId })
}

function parseWorkspaceEventPayload(payload: unknown) {
  return parseWorkspaceEvent(JSON.stringify(payload))
}

function compactWorkspaceEventForNotify(event: WorkspaceEvent): WorkspaceEvent {
  if (
    event.type === 'entry.created' ||
    event.type === 'entry.updated' ||
    event.type === 'entry.restored'
  ) {
    return {
      type: 'entries.invalidate',
      workspaceId: event.workspaceId,
    }
  }

  return event
}
