import { isExternalHref, noteShortestAliases } from '@classy/contracts/workspace-links'
import { decodeLinkPath } from '@classy/contracts/link-target'
import { and, eq, exists, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import { posix } from 'node:path'

import { db } from '@/db'
import { entryRevision, type Transaction } from '@/db/operations'
import { files, folders, jobs, notes, refs, type ImportAllocation } from '@/db/app-schema'
import { inList, insertBatches } from '@/db/lists'
import { siblingParent } from '@/server/workspace/names'
import { folderTree } from '@/server/workspace/folder-tree'
import { leasedWrite, type JobLease } from '@/server/jobs/service'
import { publishAgentNoteEvent } from '@/server/agents/events'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import { createWorkspaceResolveGraph, resolveWorkspaceHref, sourceFolderPathFor as sourceFolderPath } from '@/server/workspace/resolve'
import { renamePrefix } from './queue'
import { parseRefs, type ParsedRef } from './parse'

export function reindexNoteRefs(note: Pick<typeof notes.$inferSelect, 'id' | 'workspaceId'>) {
  return reindexSources(note.workspaceId, [note.id])
}

export async function reindexWorkspaceRefs(workspaceId: string, job?: JobLease) {
  const sources = await db.query.notes.findMany({
    where: and(eq(notes.workspaceId, workspaceId), isNull(notes.deletedAt)),
    columns: { id: true },
  })
  await reindexSources(workspaceId, sources.map(note => note.id), job)
}

// Read both the source and its targets in the transaction that replaces the
// index. An older job can run after a save or move, including on a D1 retry.
// Bound the number of note bodies held at once during an import.
export const sourceBatchSize = 32
export async function reindexSources(
  workspaceId: string, ids: string[], job?: JobLease, previousTargets?: ReadonlySet<string>,
) {
  const affected = new Set(previousTargets)
  for (let start = 0; start < ids.length; start += sourceBatchSize) {
    const batch = ids.slice(start, start + sourceBatchSize)
    const replace = async (tx: Transaction) => {
      const sources = await tx.query.notes.findMany({
        where: and(eq(notes.workspaceId, workspaceId), inList(notes.id, batch), isNull(notes.deletedAt)),
        columns: { id: true, content: true, parentFolderId: true },
      })
      return replaceRefs(tx, workspaceId, batch, sources.map(note => ({ note, links: parseRefs(note.content) })),
        undefined, job?.queue === 'refs' ? job.id : undefined)
    }
    const targets = await leasedWrite(job, replace, entryRevision(workspaceId, batch))
    if (previousTargets) for (const id of targets) affected.add(id)
  }
  if (ids.length) publishRefInvalidation(workspaceId, [...ids, ...affected])
}

type Source = Pick<typeof notes.$inferSelect, 'id' | 'content' | 'parentFolderId'>
type Rename = Pick<typeof notes.$inferSelect, 'id' | 'name' | 'parentFolderId'>

// Staged D1 reads see the previous directory. New links use the new name,
// while unchanged destinations retain their IDs until the rename is reconciled.
export async function indexCheckpoint(tx: Transaction, before: Source & Rename, note: Source & Rename & { workspaceId: string }) {
  const { workspaceId, id } = note
  const links = parseRefs(note.content)
  if (!links.length && !before.content.includes('[')) return
  const previous = await tx.query.refs.findMany({
    where: and(eq(refs.workspaceId, workspaceId), eq(refs.sourceNoteId, id)),
    columns: { rawHref: true, resolvedPath: true, targetId: true, targetType: true, kind: true, anchorStart: true, anchorEnd: true },
    orderBy: (table, { asc }) => [asc(table.anchorStart)],
  })
  const renamed = before.name !== note.name
  if (!renamed && previous.length === links.length && previous.every((row, i) =>
    row.rawHref === links[i].rawHref && row.kind === links[i].kind,
  )) {
    // A concurrent reindex may replace row IDs. The checkpoint guards the
    // source text, so the old offset still identifies each occurrence.
    const moved = links.flatMap(({ anchorStart, anchorEnd }, i) => {
      const old = previous[i]
      return old.anchorStart === anchorStart && old.anchorEnd === anchorEnd
        ? [] : [[old.anchorStart, anchorStart, anchorEnd]]
    })
    if (moved.length) await tx.run(sql`
      with positions(old, start, end) as materialized (
        select value ->> 0, value ->> 1, value ->> 2 from json_each(${JSON.stringify(moved)})
      )
      update refs set anchor_start = positions.start, anchor_end = positions.end, updated_at = ${new Date().toISOString()}
      from positions where workspace_id = ${workspaceId} and source_note_id = ${id} and anchor_start = positions.old
    `)
    return
  }

  const targets = await replaceRefs(tx, workspaceId, [id], [{ note, links }], renamed ? {
    note, links: new Map(previous.filter(row => row.targetType === 'note' || row.targetType === 'file')
      .map(row => [row.rawHref, row])),
  } : undefined)
  // Refresh both ends, including a destination that just lost its last backlink.
  for (const row of previous) if (row.targetType === 'note' && row.targetId) targets.add(row.targetId)
  return () => publishRefInvalidation(workspaceId, [id, ...targets])
}

type RenamedSource = {
  note: Rename
  links: Map<string, Pick<typeof refs.$inferSelect, 'targetType' | 'targetId' | 'resolvedPath'>>
}

// Until repair finishes, preserve both incoming IDs and the destinations
// of relative links inside a moved tree, even if someone reuses an old path.
async function pendingRenames(tx: Transaction, workspaceId: string, batch: string[], completing?: string) {
  const other = completing ? ne(jobs.id, completing) : undefined
  const direct = tx.select({ id: jobs.id }).from(jobs).where(and(other, or(
    and(eq(refs.targetType, 'note'), eq(jobs.id, sql`${renamePrefix.note} || ${refs.targetId}`)),
    and(eq(refs.targetType, 'file'), eq(jobs.id, sql`${renamePrefix.file} || ${refs.targetId}`)),
    and(eq(jobs.type, 'refs.move'), eq(jobs.id, sql`${renamePrefix.note} || ${refs.sourceNoteId}`)),
  )))
  const roots = sql`select payload ->> '$.folderId' from ${jobs}
    where type = 'refs.folder' and payload ->> '$.workspaceId' = ${workspaceId}
      ${other ? sql`and ${other}` : sql.empty()}`
  const moving = tx.$with('moving', { id: folders.id }).as(sql`
    ${folderTree(workspaceId, roots)} select id from folder_tree
  `)
  const descendants = (table: typeof notes | typeof files) =>
    tx.select({ id: table.id }).from(table).where(and(
      eq(table.workspaceId, workspaceId), isNull(table.deletedAt),
      inArray(table.parentFolderId, tx.select().from(moving)),
    ))
  // Unary + keeps SQLite on the source index (at most 32 notes), avoiding
  // a scan of every internal link in the workspace on a single edit.
  const rows = await tx.with(moving).select({
    source: refs.sourceNoteId, href: refs.rawHref, targetType: refs.targetType,
    targetId: refs.targetId, resolvedPath: refs.resolvedPath,
  }).from(refs).where(and(
    eq(sql`+${refs.workspaceId}`, workspaceId), inList(refs.sourceNoteId, batch), inArray(refs.targetType, ['note', 'file']),
    or(
      exists(direct),
      inArray(refs.sourceNoteId, descendants(notes)),
      and(eq(refs.targetType, 'note'), inArray(refs.targetId, descendants(notes))),
      and(eq(refs.targetType, 'file'), inArray(refs.targetId, descendants(files))),
    ),
  ))
  return new Map(rows.map(row => [row.source + ':' + row.href, row]))
}

async function replaceRefs(
  tx: Transaction, workspaceId: string, batch: string[],
  parsed: Array<{ note: Source; links: ParsedRef[] }>, rename?: RenamedSource, completing?: string,
) {
  const targets = new Set<string>()
  const links = parsed.flatMap(source => source.links)
  const graph = links.length ? await loadWorkspaceRefGraph(workspaceId, {
    reader: tx, rename: rename?.note,
    paths: links.filter(link => !isExternalHref(link.rawHref)).map(link => decodeLinkPath(link.rawHref)),
  }) : null
  const pending = graph && !rename ? await pendingRenames(tx, workspaceId, batch, completing) : undefined
  await tx.delete(refs).where(and(eq(refs.workspaceId, workspaceId), inList(refs.sourceNoteId, batch)))
  if (!graph) return targets
  const now = new Date().toISOString()
  for (const { note, links } of parsed) {
    const parent = sourceFolderPath(note, graph)
    for (const group of insertBatches(refs, links)) {
      await tx.insert(refs).values(group.map(link => {
        const previous = rename?.links.get(link.rawHref) ?? pending?.get(note.id + ':' + link.rawHref)
        const current = resolveWorkspaceHref(parent, link.rawHref, graph)
        const ref = previous && previous.targetId !== current.targetId ? previous : current
        if (ref.targetType === 'note' && ref.targetId) targets.add(ref.targetId)
        return {
          id: crypto.randomUUID(), workspaceId, sourceNoteId: note.id,
          targetType: ref.targetType, targetId: ref.targetId,
          rawHref: link.rawHref, resolvedPath: ref.resolvedPath, kind: link.kind,
          anchorStart: link.anchorStart, anchorEnd: link.anchorEnd,
          createdAt: now, updatedAt: now,
        }
      }))
    }
  }
  return targets
}

// An import can shadow a previously resolved path as well as fill a missing
// one. Read link metadata, then reparse only affected sources and new notes.
export async function indexImportedEntries(
  workspaceId: string, allocation: ImportAllocation, fileIds: string[], job?: JobLease,
) {
  const uploaded = new Set(fileIds)
  const names = new Set([
    ...allocation.notes.flatMap(note => noteShortestAliases(note.name)),
    ...allocation.attachments.filter(file => uploaded.has(file.id)).map(file => file.name),
  ].map(name => name.toLowerCase()))
  if (!names.size) return
  job?.signal?.throwIfAborted()
  const sources = new Set(allocation.notes.map(note => note.id))
  const previous = new Set<string>()
  for await (const rows of linkPages(workspaceId, 'internal')) {
    job?.signal?.throwIfAborted()
    for (const row of rows) {
      if (!matchesName(row.href, names)) continue
      sources.add(row.source)
      if (row.type === 'note' && row.target) previous.add(row.target)
    }
  }
  await reindexSources(workspaceId, [...sources], job, previous)
}

// Unresolved links share one (workspace, type, null) index prefix. For all
// internal links, finish the current kind before advancing to the next one.
// SQLite can then seek on rowid instead of scanning every preceding page.
async function* linkPages(workspaceId: string, scope: 'internal' | 'unresolved') {
  const pending = scope === 'unresolved'
  const filter = pending
    ? and(eq(refs.targetType, 'unresolved'), isNull(refs.targetId))
    : inArray(refs.targetType, ['note', 'file', 'unresolved'])
  const size = 1024
  const row = sql<number>`rowid`
  let cursor: { kind: string; row: number } | undefined
  let afterKind: string | undefined
  for (;;) {
    const kind = cursor ? eq(refs.kind, cursor.kind) : afterKind === undefined ? undefined : gt(refs.kind, afterKind)
    const rows = await db.select({
      source: refs.sourceNoteId, href: refs.rawHref, type: refs.targetType, target: refs.targetId,
      kind: refs.kind, row,
    }).from(refs).where(and(
      eq(refs.workspaceId, workspaceId), filter, pending ? undefined : kind,
      cursor && gt(row, cursor.row),
    )).orderBy(...(pending ? [row] : [refs.kind, row])).limit(size)
    if (rows.length) yield rows
    if (rows.length === size) {
      cursor = rows[rows.length - 1]
    } else {
      if (pending || !cursor) return
      afterKind = cursor.kind
      cursor = undefined
    }
  }
}

function matchesName(href: string, names: ReadonlySet<string>) {
  const name = posix.basename(decodeLinkPath(href)).toLowerCase()
  return !name || name === '.' || name === '..' || names.has(name)
}

export async function resolvePendingRefs(
  workspaceId: string, names: ReadonlySet<string>, moved?: Set<string>, job?: JobLease,
) {
  const sources = new Set<string>()
  for await (const rows of linkPages(workspaceId, 'unresolved')) {
    job?.signal?.throwIfAborted()
    for (const row of rows) {
      if (moved?.has(row.source) || matchesName(row.href, names)) sources.add(row.source)
    }
  }
  await reindexSources(workspaceId, [...sources], job)
}

// Root, relative and bare links all end in the same basename. SQLite lower()
// only folds ASCII, so let the full resolver handle Unicode and directory paths.
function candidateNames(paths: Iterable<string>) {
  const names = new Set<string>()
  for (const path of paths) {
    const name = posix.basename(path).toLowerCase()
    if (!name || name === '.' || name === '..' || /[^ -~]/.test(name)) return
    names.add(name)
    if (name.endsWith('.md')) names.add(name.slice(0, -3))
  }
  return [...names]
}

export async function loadWorkspaceRefGraph(
  workspaceId: string,
  { reader = db, rename, paths }: { reader?: Pick<typeof db, 'query'>; rename?: Rename; paths?: Iterable<string> } = {},
) {
  const names = paths ? candidateNames(paths) : undefined
  if (names?.length === 0) return createWorkspaceResolveGraph({ files: [], folders: [], notes: [] })
  const workspaceFolders = await reader.query.folders.findMany({
    where: and(eq(folders.workspaceId, workspaceId), isNull(folders.deletedAt)),
    columns: { id: true, name: true, parentFolderId: true },
  })
  // Match the active sibling indexes. Bound the number of folder/name probes
  // for bulk reindexing and fall back to one pass over the directory.
  function candidates(table: typeof files | typeof notes) {
    if (!names || (workspaceFolders.length + 1) * names.length > 1024) return
    return and(inList(siblingParent(table), ['', ...workspaceFolders.map(f => f.id)]), inList(sql`lower(${table.name})`, names))
  }
  const [workspaceFiles, workspaceNotes] = await Promise.all([
    reader.query.files.findMany({
      where: and(eq(files.workspaceId, workspaceId), isNull(files.deletedAt), candidates(files)),
      columns: { id: true, path: true },
    }),
    reader.query.notes.findMany({
      where: and(eq(notes.workspaceId, workspaceId), isNull(notes.deletedAt), candidates(notes)),
      columns: { id: true, name: true, parentFolderId: true },
    }),
  ])

  if (rename) {
    const current = workspaceNotes.find(row => row.id === rename.id)
    if (current) current.name = rename.name
    else workspaceNotes.push(rename)
  }
  return createWorkspaceResolveGraph({
    files: workspaceFiles,
    folders: workspaceFolders,
    notes: workspaceNotes,
  })
}

type RefWriter = Pick<typeof db, 'selectDistinct' | 'update' | 'delete'>

// Read affected sources before any staged D1 writes. The caller publishes
// invalidations only once, after the directory and link changes commit.
export async function removeEntryRefs(
  tx: RefWriter,
  workspaceId: string,
  { noteIds = [], fileIds = [] }: { noteIds?: string[], fileIds?: string[] },
) {
  const incoming = and(eq(refs.workspaceId, workspaceId), or(
    noteIds.length ? and(eq(refs.targetType, 'note'), inList(refs.targetId, noteIds)) : undefined,
    fileIds.length ? and(eq(refs.targetType, 'file'), inList(refs.targetId, fileIds)) : undefined,
  ))
  const sources = noteIds.length || fileIds.length
    ? await tx.selectDistinct({ id: refs.sourceNoteId, type: refs.targetType }).from(refs).where(incoming)
    : []
  if (sources.length) {
    await tx.update(refs).set({ targetType: 'unresolved', targetId: null, updatedAt: new Date().toISOString() })
      .where(incoming)
  }
  if (noteIds.length) {
    await tx.delete(refs).where(and(eq(refs.workspaceId, workspaceId), inList(refs.sourceNoteId, noteIds)))
  }
  const removed = new Set(noteIds)
  const affected = sources.filter(row => !removed.has(row.id))
  return () => {
    if (!affected.length) return
    for (const row of affected) {
      if (row.type === 'file') publishAgentNoteEvent({ workspaceId, noteId: row.id, type: 'files.changed' })
    }
    publishRefInvalidation(workspaceId, affected.map(row => row.id))
  }
}

// A file can be referenced more than once. Send one wake-up per note and
// leave file identity and metadata to the authorized read endpoints.
export async function notifyFileChange(workspaceId: string, fileId: string) {
  try {
    const rows = await db.selectDistinct({ id: refs.sourceNoteId }).from(refs).where(and(
      eq(refs.workspaceId, workspaceId), eq(refs.targetType, 'file'), eq(refs.targetId, fileId),
    ))
    if (rows.length) publishRefInvalidation(workspaceId, rows.map(row => row.id), true)
  } catch (error) {
    console.warn('[refs] Could not notify references after saving the file', { workspaceId, fileId, error })
  }
}

function publishRefInvalidation(workspaceId: string, sources: string[], fileChanged = false) {
  const noteIds = Array.from(new Set(sources))
  if (fileChanged) {
    for (const noteId of noteIds) publishAgentNoteEvent({ workspaceId, noteId, type: 'files.changed' })
  }
  publishWorkspaceEvent({ type: 'refs.invalidate', workspaceId, noteIds })
}

type TreeReader = Pick<typeof db, 'select'>

export async function listFolderNoteIds(workspaceId: string, folderId: string) {
  const rows = await db.select({ id: notes.id }).from(notes).where(inFolderTree(notes, workspaceId, folderId))
  return rows.map(row => row.id)
}

export async function listFolderTargets(workspaceId: string, folderId: string, reader: TreeReader = db) {
  const entries = (table: typeof notes | typeof files) =>
    reader.select({ id: table.id, name: table.name }).from(table).where(inFolderTree(table, workspaceId, folderId))
  const [sources, assets] = await Promise.all([entries(notes), entries(files)])
  return {
    noteIds: sources.map(row => row.id),
    fileIds: assets.map(row => row.id),
    aliases: [...sources.flatMap(row => noteShortestAliases(row.name)), ...assets.map(row => row.name)],
  }
}

function inFolderTree(table: typeof notes | typeof files, workspaceId: string, folderId: string) {
  const tree = folderTree(workspaceId, folderId)
  return and(
    eq(table.workspaceId, workspaceId), isNull(table.deletedAt),
    sql`${table.parentFolderId} in (${tree} select id from folder_tree)`,
  )
}
