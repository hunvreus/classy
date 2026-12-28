import { eq } from 'drizzle-orm'

import { db } from '@/db'
import { agents, noteEditBuffers, type notes, noteVersionActors, noteVersionAttributions, noteVersions } from '@/db/app-schema'
import { user } from '@/db/auth-schema'
import { inList } from '@/db/lists'
import { desktopActorName } from '@/server/actors'
import { connectionDisplayName } from '@/server/agents/display-name'
import { deployment } from '@/server/deployment'

type Author = Pick<typeof noteVersionActors.$inferSelect, 'actorKind' | 'agentId' | 'userId'>

async function historyAuthors(rows: Author[]) {
  const userIds = new Set<string>()
  const agentIds = new Set<string>()
  for (const row of rows) {
    if (row.userId) userIds.add(row.userId)
    if (row.agentId) agentIds.add(row.agentId)
  }

  const [people, connections] = await Promise.all([
    userIds.size
      ? db.select({ id: user.id, name: user.name, handle: user.handle, image: user.image })
        .from(user).where(inList(user.id, [...userIds]))
      : [],
    agentIds.size
      ? db.select({ id: agents.id, name: connectionDisplayName }).from(agents).where(inList(agents.id, [...agentIds]))
      : [],
  ])
  const usersById = new Map(people.map(person => [person.id, person]))
  const agentsById = new Map(connections.map(agent => [agent.id, agent]))

  return ({ actorKind, userId, agentId }: Author) => {
    if (actorKind === 'agent' && agentId) {
      const agent = agentsById.get(agentId)
      return agent && { ...agent, kind: 'agent' as const, handle: null, email: null, image: null }
    }
    const person = userId ? usersById.get(userId) : undefined
    return person && {
      ...person, kind: 'user' as const, email: null,
      name: actorKind === 'desktop' ? desktopActorName(person.name) : person.name,
    }
  }
}

async function versionDetails(noteId: string, versionIds: string[], includePending: boolean) {
  const authorColumns = {
    actorKind: noteVersionActors.actorKind, agentId: noteVersionActors.agentId, userId: noteVersionActors.userId,
  }
  const [authors, attributions, pending] = await Promise.all([
    versionIds.length
      ? db.select({ ...authorColumns, versionId: noteVersionActors.versionId }).from(noteVersionActors)
        .where(inList(noteVersionActors.versionId, versionIds))
      : [],
    versionIds.length
      ? db.select({ versionId: noteVersionAttributions.versionId, payload: noteVersionAttributions.payload })
        .from(noteVersionAttributions).where(inList(noteVersionAttributions.versionId, versionIds))
      : [],
    includePending
      ? db.select({ actorKind: noteEditBuffers.actorKind, agentId: noteEditBuffers.agentId, userId: noteEditBuffers.userId })
        .from(noteEditBuffers).where(eq(noteEditBuffers.noteId, noteId))
      : [],
  ])

  const resolve = await historyAuthors([...authors, ...pending])
  type Actor = NonNullable<ReturnType<typeof resolve>>
  const byVersion = new Map<string, Actor[]>()
  for (const row of authors) {
    const actor = resolve(row)
    if (!actor) continue
    const list = byVersion.get(row.versionId) ?? []
    list.push(actor)
    byVersion.set(row.versionId, list)
  }
  const unique = new Map<string, Actor>()
  for (const row of pending) {
    const actor = resolve(row)
    if (actor) unique.set(actor.kind + ':' + actor.id, actor)
  }
  return {
    authors: byVersion,
    attributions: new Map(attributions.map(row => [row.versionId, row.payload])),
    pending: [...unique.values()],
  }
}

export async function noteHistory(note: typeof notes.$inferSelect) {
  const versions = await db.query.noteVersions.findMany({
    where: eq(noteVersions.noteId, note.id),
    columns: { id: true, noteId: true, number: true, name: true, content: true, trigger: true, createdAt: true },
    orderBy: (table, { desc }) => [desc(table.number)],
    limit: 50,
  })
  const latest = versions[0]
  const currentId = latest && latest.name === note.name && latest.content === note.content ? latest.id : null
  const since = await deployment.historySince?.(note.workspaceId)
  const visible = versions.filter(version => !since || version.createdAt >= since || version.id === currentId)
  const details = await versionDetails(note.id, visible.map(version => version.id), currentId === null)
  const history = visible.map(version => ({
    ...version,
    actors: details.authors.get(version.id) ?? [],
    attribution: details.attributions.get(version.id) ?? null,
    current: version.id === currentId,
  }))

  // The edit buffer belongs to the current document until the next snapshot.
  if (currentId !== null) return history
  return [{
    id: `current-${note.id}-${note.updatedAt}`,
    noteId: note.id,
    number: (latest?.number ?? 0) + 1,
    name: note.name,
    content: note.content,
    actors: details.pending,
    attribution: null,
    trigger: 'edit',
    createdAt: note.updatedAt,
    current: true,
  }, ...history]
}
