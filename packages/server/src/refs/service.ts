import { decodeLinkPath, encodeMarkdownHref, encodeWikilinkTarget } from '@classy/contracts/link-target'
import type { LinkPath, LinkSyntax } from '@classy/contracts/workspace-config'
import { isBareWorkspaceHref, workspaceLinkPath } from '@classy/contracts/workspace-links'
import { and, eq, isNull, or } from 'drizzle-orm'

import { db } from '@/db'
import { notes, refs, workspaces } from '@/db/app-schema'
import { inList } from '@/db/lists'
import type { JobLease } from '@/server/jobs/service'
import type { ActorRef } from '@/server/actors'
import { resolveWorkspaceHref, sourceFolderPathFor, type WorkspaceResolveGraph } from '@/server/workspace/resolve'
import { listFolderTargets, loadWorkspaceRefGraph, reindexSources, resolvePendingRefs, sourceBatchSize } from './indexing'
import { parseRefs } from './parse'
import { applyNoteRewrite } from './rewrite'

export { reindexNoteRefs, reindexWorkspaceRefs } from './indexing'
export { listNoteRefsForUser, listResourceRefs } from './views'

type IndexedRef = typeof refs.$inferSelect
type TargetChange = {
  actor: ActorRef
  workspaceId: string
  aliases: string[]
  // A renamed note changes its inbound links. A moved note also changes its base folder.
  noteIds?: string[]
  fileIds?: string[]
  sourcesMoved?: boolean
  job?: JobLease
}

export async function reconcileFolderRefs(
  actor: ActorRef, workspaceId: string, folderId: string, action: 'move' | 'restore',
) {
  const { aliases, noteIds, fileIds } = await listFolderTargets(workspaceId, folderId)
  if (!aliases.length) return
  // Restored notes have no saved outbound IDs. Resolve their original text
  // against the restored tree without reformatting it as a move.
  if (action === 'restore') {
    await reconcileTargetRefs({ actor, workspaceId, aliases })
    await reindexSources(workspaceId, noteIds)
  } else {
    await reconcileTargetRefs({ actor, workspaceId, aliases, noteIds, fileIds, sourcesMoved: true })
  }
}

// Use IDs from before the change and paths from after it. Reindexing partway
// through a note could silently redirect its remaining links to a new sibling.
export async function reconcileTargetRefs(change: TargetChange) {
  const { workspaceId, aliases, actor } = change
  const names = new Set(aliases.map(name => name.toLowerCase()))
  const changed = { note: new Set(change.noteIds), file: new Set(change.fileIds) }
  const linked = await db.query.refs.findFirst({
    columns: { id: true },
    where: and(eq(refs.workspaceId, workspaceId), or(eq(refs.targetType, 'note'), eq(refs.targetType, 'file'))),
  })
  if (!linked) return resolvePendingRefs(workspaceId, names, change.sourcesMoved ? changed.note : undefined)

  // Only entries sharing the new names can introduce ambiguity. A moved
  // source may also link to unrelated targets, but only load those if needed.
  let graph = await loadWorkspaceRefGraph(workspaceId, { paths: names })
  const targets = { note: new Set(changed.note), file: new Set(changed.file) }
  const ambiguous = new Set<string>()
  for (const name of names) {
    const matches = graph.byAlias.get(name)
    if (!matches || matches.length < 2) continue
    ambiguous.add(name)
    for (const match of matches) targets[match.type].add(match.id)
  }

  const affected = or(
    change.sourcesMoved && change.noteIds?.length ? inList(refs.sourceNoteId, change.noteIds) : undefined,
    targets.note.size ? and(eq(refs.targetType, 'note'), inList(refs.targetId, [...targets.note])) : undefined,
    targets.file.size ? and(eq(refs.targetType, 'file'), inList(refs.targetId, [...targets.file])) : undefined,
  )
  if (affected) {
    const rows = await db.query.refs.findMany({ where: and(eq(refs.workspaceId, workspaceId), affected) })
    if (rows.length) {
      // Outbound links of moved notes can point outside the changed names.
      // If a saved ID no longer matches its old path, resolve by ID in the full tree.
      const missingTarget = ({ targetId, targetType }: IndexedRef) =>
        targetId && (targetType === 'note' || targetType === 'file') && !graph.byId[targetType].has(targetId)
      if (rows.some(missingTarget)) {
        const paths = [...names, ...rows.filter(missingTarget).map(row => decodeLinkPath(row.rawHref))]
        graph = await loadWorkspaceRefGraph(workspaceId, { paths })
        if (rows.some(missingTarget)) graph = await loadWorkspaceRefGraph(workspaceId)
      }
      const workspace = await db.query.workspaces.findFirst({
        where: eq(workspaces.id, workspaceId), columns: { config: true },
      })
      await rewriteSources({
        actor, workspaceId, rows, graph, changed, ambiguous, sourcesMoved: change.sourcesMoved, job: change.job,
        linkPath: workspace?.config.links?.path ?? 'absolute',
      })
    }
  }
  await resolvePendingRefs(workspaceId, names)
}

type RewriteContext = {
  actor: ActorRef
  workspaceId: string
  graph: WorkspaceResolveGraph
  linkPath: LinkPath
  changed: { note: Set<string>; file: Set<string> }
  ambiguous: Set<string>
  sourcesMoved?: boolean
  job?: JobLease
}

async function rewriteSources({ rows, ...context }: RewriteContext & { rows: IndexedRef[] }) {
  const bySource = new Map<string, Map<number, IndexedRef>>()
  for (const row of rows) {
    let indexed = bySource.get(row.sourceNoteId)
    if (!indexed) {
      indexed = new Map()
      bySource.set(row.sourceNoteId, indexed)
    }
    indexed.set(row.anchorStart, row)
  }

  let retry = false
  const unchanged: string[] = []
  const ids = Array.from(bySource.keys())
  for (let start = 0; start < ids.length; start += sourceBatchSize) {
    const batch = ids.slice(start, start + sourceBatchSize)
    const sources = await db.query.notes.findMany({
      where: and(eq(notes.workspaceId, context.workspaceId), inList(notes.id, batch), isNull(notes.deletedAt)),
    })
    for (const note of sources) {
      const indexed = bySource.get(note.id)
      const plan = indexed && planRewrite(context, note, indexed)
      if (!plan) continue
      if (!plan.changes.length) {
        unchanged.push(note.id)
        continue
      }
      context.job?.signal?.throwIfAborted()
      const status = await applyNoteRewrite(context.actor, note, plan.reason, plan.changes, context.job)
      if (status === 'unavailable') retry = true
    }
  }
  // Moving a folder can change every resolved path while preserving the
  // relative links inside it. Refresh those sources together, without edits.
  await reindexSources(context.workspaceId, unchanged, context.job)
  if (retry && context.job) throw new Error('Live document unavailable for link repair')
}

function planRewrite(context: RewriteContext, note: typeof notes.$inferSelect, indexed: Map<number, IndexedRef>) {
  const { graph, changed, linkPath, ambiguous } = context
  const folder = sourceFolderPathFor(note, graph)
  const moved = context.sourcesMoved && changed.note.has(note.id)
  let targetMoved = false
  const changes = parseRefs(note.content).flatMap(parsed => {
    const ref = indexed.get(parsed.anchorStart)
    if (!ref || parsed.anchorEnd !== ref.anchorEnd || parsed.rawHref !== ref.rawHref) return []
    const { targetId, targetType, rawHref } = ref
    if (!targetId || (targetType !== 'note' && targetType !== 'file')) return []
    const target = graph.byId[targetType].get(targetId)
    if (!target) return []
    const renamed = changed[targetType].has(targetId)
    targetMoved ||= renamed
    if (!moved && !renamed) {
      // Imported names can mix literal and percent-encoded characters.
      const name = decodeLinkPath(rawHref)
      const expand = linkPath === 'shortest' && isBareWorkspaceHref(name) && ambiguous.has(name.toLowerCase())
      const resolved = resolveWorkspaceHref(folder, rawHref, graph)
      if (!expand && resolved.targetType === targetType && resolved.targetId === targetId) return []
    }
    const newText = formatHref(parsed.syntax, linkPath, folder, target.path, graph)
    if (newText === rawHref) return []
    return [{ from: ref.anchorStart, to: ref.anchorEnd, oldText: rawHref, newText, ref }]
  })
  if (!moved && !targetMoved && !changes.length) return
  const reason = moved ? 'source_moved' : targetMoved ? 'target_moved'
    : linkPath === 'shortest' ? 'shortest_ambiguous' : 'path_shadowed'
  return { reason, changes }
}

export function formatHref(
  syntax: LinkSyntax,
  linkPath: LinkPath,
  sourceFolderPath: string,
  targetPath: string,
  graph: WorkspaceResolveGraph,
) {
  const path = workspaceLinkPath(graph, sourceFolderPath, targetPath, linkPath)
  return syntax === 'wikilink' ? encodeWikilinkTarget(path) : encodeMarkdownHref(path)
}
