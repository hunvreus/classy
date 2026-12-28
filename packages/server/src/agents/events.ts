import type { ActorRef } from '@/server/actors'
import { agentEvents } from '@/db/events'

export type AgentNoteEventType =
  | 'text.settled'
  | 'comments.changed'
  | 'files.changed'
  | 'presence.changed'
  | 'note.locked'
  | 'note.deleted'

export type AgentNoteEvent = {
  id: string
  noteId: string
  workspaceId: string
  type: AgentNoteEventType
  createdAt: string
  data: Record<string, unknown>
}

export type AgentPresenceStatus =
  | 'reading'
  | 'thinking'
  | 'commenting'
  | 'editing'
  | 'waiting'
  | 'completed'
  | 'error'

export type AgentPresence = {
  agentId: string
  instanceId: string | null
  name: string
  noteId: string
  workspaceId: string
  status: AgentPresenceStatus
  summary: string | null
  selection: Record<string, unknown> | null
  updatedAt: string
  expiresAt: string
}

const DEFAULT_PRESENCE_TTL_MS = 60_000
const presenceByKey = new Map<string, AgentPresence>()

export function publishAgentNoteEvent(input: {
  data?: Record<string, unknown>
  noteId: string
  type: AgentNoteEventType
  workspaceId: string
}) {
  const event: AgentNoteEvent = {
    id: crypto.randomUUID(),
    noteId: input.noteId,
    workspaceId: input.workspaceId,
    type: input.type,
    createdAt: new Date().toISOString(),
    data: input.data ?? {},
  }
  agentEvents.publish(event)
  return event
}

export function publishSettledText(note: { id: string; workspaceId: string; updatedAt: string }, actor: ActorRef) {
  publishAgentNoteEvent({
    noteId: note.id, workspaceId: note.workspaceId, type: 'text.settled',
    data: { revision: Date.parse(note.updatedAt), ...(actor.kind === 'agent' && { agentId: actor.agentId }) },
  })
}

export const listAgentNoteEvents = agentEvents.list
export const subscribeAgentNoteEvents = agentEvents.subscribe

export function upsertAgentPresence(input: {
  agentId: string
  instanceId: string | null
  name: string
  noteId: string
  selection: Record<string, unknown> | null
  status: AgentPresenceStatus
  summary: string | null
  workspaceId: string
}) {
  pruneExpiredPresence()

  const now = new Date()
  const updatedAt = now.toISOString()
  const expiresAt = new Date(now.getTime() + DEFAULT_PRESENCE_TTL_MS).toISOString()
  const presence: AgentPresence = {
    agentId: input.agentId,
    instanceId: input.instanceId,
    name: input.name,
    noteId: input.noteId,
    workspaceId: input.workspaceId,
    status: input.status,
    summary: input.summary,
    selection: input.selection,
    updatedAt,
    expiresAt,
  }

  presenceByKey.set(presenceKey(input.noteId, input.agentId, input.instanceId), presence)
  publishAgentNoteEvent({
    noteId: input.noteId,
    workspaceId: input.workspaceId,
    type: 'presence.changed',
    data: { agentId: input.agentId, instanceId: input.instanceId, status: input.status },
  })

  return presence
}

export function listAgentPresence(noteId: string) {
  pruneExpiredPresence()
  return Array.from(presenceByKey.values()).filter((presence) => presence.noteId === noteId)
}

export function ackAgentNoteEvents(input: {
  agentId: string
  instanceId: string | null
  noteId: string
  upToId: string
}) {
  return agentEvents.acknowledge(input.noteId, JSON.stringify([input.agentId, input.instanceId]), input.upToId)
}

function presenceKey(noteId: string, agentId: string, instanceId: string | null) {
  return `${noteId}:${agentId}:${instanceId ?? ''}`
}

function pruneExpiredPresence() {
  const now = new Date().toISOString()
  for (const [key, presence] of presenceByKey) {
    if (presence.expiresAt <= now) {
      presenceByKey.delete(key)
    }
  }
}
