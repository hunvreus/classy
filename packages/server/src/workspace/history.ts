import { insertBatches } from '@/db/lists'
import type { Transaction } from '@/db/operations'
import { desc, eq, sql } from 'drizzle-orm'

import { noteVersionActors, noteVersions } from '@/db/app-schema'
import { collapseVersionAttribution, type VersionEditInput } from '@/server/workspace/version-attribution'
import type { VersionActorInput } from '@/server/workspace/version-types'
import { agentRequestScope } from '@/server/agents/request-actor'

export type { VersionActorInput } from '@/server/workspace/version-types'

const SNAPSHOT_INTERVAL_MS = 3 * 60 * 1000

type NormalizedVersionActor = {
  desktop?:boolean
  agentId: string | null
  firstSeenAt: string
  kind: 'agent' | 'user'
  lastSeenAt: string
  userId: string | null
}

export async function maybeInsertEditVersion(
  tx: Transaction,
  input: {
    noteId: string
    name: string
    content: string
    actors: Array<VersionActorInput>
    createdAt: string
    latestCreatedAt: string | null
    edits?: VersionEditInput[]
    force?: boolean
    trigger?: string
  },
): Promise<string | null> {
  const actors = normalizeActors(input.actors)
  if (actors.length === 0) {
    return null
  }

  const { latestCreatedAt } = input
  if (!input.force && latestCreatedAt && Date.now() - Date.parse(latestCreatedAt) < SNAPSHOT_INTERVAL_MS) {
    return null
  }
  const latest = latestCreatedAt === null ? undefined : await tx.query.noteVersions.findFirst({
    where: eq(noteVersions.noteId, input.noteId),
    columns: { name: true, content: true },
    orderBy: [desc(noteVersions.number)],
  })
  if (latest && latest.content === input.content && latest.name === input.name) return null

  const versionId = await insertVersionSnapshot(tx, {
    noteId: input.noteId,
    name: input.name,
    content: input.content,
    actors,
    trigger: input.trigger ?? 'edit',
    createdAt: input.createdAt,
  })
  await collapseVersionAttribution(tx, {
    actors,
    afterContent: input.content,
    pending: input.edits,
    beforeContent: latest?.content ?? '',
    createdAt: input.createdAt,
    noteId: input.noteId,
    versionId,
  })

  return versionId
}

export async function insertVersionSnapshot(
  tx: Transaction,
  input: {
    noteId: string
    name: string
    content: string
    actors: Array<NormalizedVersionActor | VersionActorInput>
    trigger: string
    createdAt: string
  },
) {
  const id = crypto.randomUUID()
  const actors = normalizeActors(input.actors)

  await tx.insert(noteVersions).values({
    id,
    noteId: input.noteId,
    number: sql`(select coalesce(max(number), 0) + 1 from ${noteVersions} where note_id = ${input.noteId})`,
    name: input.name,
    content: input.content,
    state: 'snapshot',
    trigger: input.trigger,
    createdAt: input.createdAt,
  })

  for (const batch of insertBatches(noteVersionActors, actors)) {
    await tx.insert(noteVersionActors).values(
      batch.map((actor) => ({
        versionId: id,
        actorKind: actor.desktop?'desktop':actor.kind,
        userId: actor.userId,
        agentId: actor.agentId,
        firstSeenAt: actor.firstSeenAt,
        lastSeenAt: actor.lastSeenAt,
      })),
    )
  }

  return id
}

function normalizeActors(actors: Array<VersionActorInput> | null | undefined) {
  const actorByKey = new Map<string, NormalizedVersionActor>()

  for (const actor of actors ?? []) {
    const normalized = normalizeActor(actor)
    if (!normalized) {
      continue
    }

    const key = actorKey(normalized)
    const current = actorByKey.get(key)
    actorByKey.set(key, {
      ...normalized,
      desktop:current ? Boolean(current.desktop && normalized.desktop) : normalized.desktop,
      firstSeenAt: minDateString(current?.firstSeenAt ?? normalized.firstSeenAt, normalized.firstSeenAt),
      lastSeenAt: maxDateString(current?.lastSeenAt ?? normalized.lastSeenAt, normalized.lastSeenAt),
    })
  }

  return Array.from(actorByKey.values())
}

export function userVersionActor(userId: string, timestamp: string): VersionActorInput {
  const actor = agentRequestScope.getStore()?.actor
  if (actor?.ownerUserId === userId) return agentVersionActor(actor.agentId, timestamp)
  return {
    kind: 'user',
    userId,
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
  }
}

export function agentVersionActor(agentId: string, timestamp: string): VersionActorInput {
  return {
    kind: 'agent',
    agentId,
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
  }
}

function normalizeActor(actor: VersionActorInput): NormalizedVersionActor | null {
  const kind = actor.kind ?? (actor.agentId ? 'agent' : 'user')
  if (kind === 'agent') {
    if (!actor.agentId) {
      return null
    }

    return {
      agentId: actor.agentId,
      firstSeenAt: actor.firstSeenAt,
      kind,
      lastSeenAt: actor.lastSeenAt,
      userId: null,
    }
  }

  if (!actor.userId) {
    return null
  }

  return {
    agentId: null,
    firstSeenAt: actor.firstSeenAt,
    kind,
    lastSeenAt: actor.lastSeenAt,
    desktop:actor.desktop,
    userId: actor.userId,
  }
}

function actorKey(actor: NormalizedVersionActor) {
  return actor.kind === 'agent'
    ? `agent:${actor.agentId}`
    : `user:${actor.userId}`
}

function minDateString(left: string, right: string) {
  return Date.parse(left) <= Date.parse(right) ? left : right
}

function maxDateString(left: string, right: string) {
  return Date.parse(left) >= Date.parse(right) ? left : right
}
