import type * as Y from 'yjs'
import { colorForUser } from '@/lib/collab/palette'
import { toCollabAwarenessAgent } from '@/lib/collab/presence'
import type { CollabAgentPresencePayload } from './invalidation'

type Payload = Omit<CollabAgentPresencePayload, 'instanceId' | 'summary' | 'selection'> &
  Partial<Pick<CollabAgentPresencePayload, 'instanceId' | 'summary' | 'selection'>>

export function agentAwareness(doc: Y.Doc, data: Payload, relative: typeof Y.createRelativePositionFromTypeIndex) {
  const text = doc.getText('content')
  const position = (value: number) => relative(text, Math.max(0, Math.min(text.length, Math.trunc(value))))
  const { anchor, head } = data.selection ?? {}
  const cursor = typeof anchor === 'number' && typeof head === 'number' && Number.isFinite(anchor) && Number.isFinite(head)
    ? { anchor: position(anchor), head: position(head), activity: data.updatedAt }
    : null
  const id = 'agent:' + data.agentId
  return {
    agent: {
      id: data.agentId, instanceId: data.instanceId ?? null, status: data.status, summary: data.summary ?? null,
      selection: data.selection ?? null, updatedAt: data.updatedAt, expiresAt: data.expiresAt,
    },
    user: toCollabAwarenessAgent({
      id: data.instanceId ? id + ':' + data.instanceId : id, name: data.name, color: colorForUser(id),
    }),
    ...(cursor ? { cursor } : {}),
  }
}
