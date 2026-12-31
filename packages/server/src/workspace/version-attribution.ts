import { lineChanges } from '@classy/contracts/line-changes'
import type { toTextReplacement } from '@classy/contracts/merge'
import type { Transaction } from '@/db/operations'
import { insertBatches } from '@/db/lists'
import { createHash } from 'node:crypto'

import { asc, eq } from 'drizzle-orm'

import { noteEditBuffers, noteVersionAttributions, type NoteVersionAttributionPayload } from '@/db/app-schema'

import type { VersionActorInput } from '@/server/workspace/version-types'

const MAX_PREVIEW_TEXT = 64_000
const MIN_TEXT_MATCH = 8

export type VersionEditInput = {
  actorKind: 'agent' | 'user'
  agentId: string | null
  createdAt: string
  fromPos: number
  newText: string
  oldText: string
  sequence: number
  toPos: number
  truncated: boolean
  userId: string | null
}

// Bound attribution before recording an edit. The Yjs update and offsets
// always describe the full replacement, even if the preview is clipped.
export function versionEdit(
  actor: Pick<VersionActorInput, 'kind' | 'userId' | 'agentId'>,
  change: ReturnType<typeof toTextReplacement>,
  sequence: number,
  createdAt = new Date().toISOString(),
): VersionEditInput {
  const kind = actor.kind ?? (actor.agentId ? 'agent' : 'user')
  return boundEdit({
    actorKind: kind,
    agentId: kind === 'agent' ? actor.agentId ?? null : null,
    userId: kind === 'user' ? actor.userId ?? null : null,
    fromPos: change.from, toPos: change.to, oldText: change.oldText, newText: change.newText,
    createdAt, sequence, truncated: false,
  })
}

function boundEdit(edit: VersionEditInput): VersionEditInput {
  if (edit.oldText.length <= MAX_PREVIEW_TEXT && edit.newText.length <= MAX_PREVIEW_TEXT) return edit
  return { ...edit, oldText: previewText(edit.oldText), newText: previewText(edit.newText), truncated: true }
}

type BufferedEdit = typeof noteEditBuffers.$inferSelect

type DiffHunk = {
  afterEnd: number
  afterLineCount: number
  afterStart: number
  afterStartLine: number
  beforeEnd: number
  beforeLineCount: number
  beforeStart: number
  beforeStartLine: number
  kind: 'delete' | 'insert' | 'replace'
  newText: string
  oldText: string
}

type ActorRef = {
  kind: 'agent' | 'user'
  id: string
}

// Compose adjacent typing and runs of Delete or Backspace within one save.
// Never cross an author, a cursor jump, a truncation or a snapshot boundary.
export function compactEdits(edits: readonly VersionEditInput[]) {
  const result: VersionEditInput[] = []
  for (const input of edits) {
    // Pending logs can predate the limit on Worker attribution.
    const edit = boundEdit(input)
    const last = result.at(-1)
    if (last && !last.truncated && !edit.truncated && last.actorKind === edit.actorKind &&
        last.userId === edit.userId && last.agentId === edit.agentId) {
      if (!last.oldText && !edit.oldText && last.fromPos + last.newText.length === edit.fromPos &&
          last.newText.length + edit.newText.length <= MAX_PREVIEW_TEXT) {
        last.newText += edit.newText
        continue
      }
      if (!last.newText && !edit.newText && last.oldText.length + edit.oldText.length <= MAX_PREVIEW_TEXT) {
        if (edit.fromPos === last.fromPos) {
          last.oldText += edit.oldText
          last.toPos += edit.toPos - edit.fromPos
          continue
        }
        if (edit.toPos === last.fromPos) {
          last.oldText = edit.oldText + last.oldText
          last.fromPos = edit.fromPos
          continue
        }
      }
    }
    result.push({ ...edit })
  }
  return result
}

export async function insertEditBufferRows(
  tx: Transaction,
  input: {
    edits: Array<VersionEditInput>
    noteId: string
    workspaceId: string
  },
) {
  for (const batch of insertBatches(noteEditBuffers, compactEdits(input.edits))) {
    await tx.insert(noteEditBuffers).values(
      batch.map((edit) => ({
        id: crypto.randomUUID(),
        noteId: input.noteId,
        workspaceId: input.workspaceId,
        ...edit,
      })),
    )
  }
}

export async function collapseVersionAttribution(
  tx: Transaction,
  input: {
    actors: Array<VersionActorInput>
    afterContent: string
    beforeContent: string
    createdAt: string
    noteId: string
    versionId: string
    pending?: VersionEditInput[]
  },
) {
  const edits = await tx.query.noteEditBuffers.findMany({
    where: eq(noteEditBuffers.noteId, input.noteId),
    orderBy: [asc(noteEditBuffers.createdAt), asc(noteEditBuffers.sequence)],
  })
  const payload = buildVersionAttributionPayload({
    actors: input.actors,
    afterContent: input.afterContent,
    beforeContent: input.beforeContent,
    edits: [...edits, ...compactEdits(input.pending ?? [])],
    generatedAt: input.createdAt,
  })

  await tx.insert(noteVersionAttributions).values({
    versionId: input.versionId,
    payload,
    createdAt: input.createdAt,
  })
  await tx.delete(noteEditBuffers).where(eq(noteEditBuffers.noteId, input.noteId))

  return payload
}

export function buildVersionAttributionPayload(input: {
  actors: Array<VersionActorInput>
  afterContent: string
  beforeContent: string
  edits: Array<Pick<BufferedEdit, 'actorKind' | 'agentId' | 'fromPos' | 'newText' | 'oldText' | 'toPos' | 'truncated' | 'userId'>>
  generatedAt: string
}): NoteVersionAttributionPayload {
  const { hunks, exact } = buildLineHunks(input.beforeContent, input.afterContent)
  const actorRefs = collectActors(input.actors, input.edits)

  return {
    version: 1,
    complete: exact && input.edits.length > 0 && input.edits.every((edit) => !edit.truncated),
    generatedAt: input.generatedAt,
    actors: actorRefs,
    hunks: hunks.map((hunk) => {
      const actor = exact || actorRefs.length === 1 ? resolveHunkActor(hunk, input.edits, actorRefs) : null
      return {
        actor,
        afterLineCount: hunk.afterLineCount,
        afterStartLine: hunk.afterStartLine,
        beforeLineCount: hunk.beforeLineCount,
        beforeStartLine: hunk.beforeStartLine,
        kind: hunk.kind,
        preview: {
          before: previewText(hunk.oldText),
          beforeHash: hunk.oldText.length > MAX_PREVIEW_TEXT ? hashText(hunk.oldText) : null,
          after: previewText(hunk.newText),
          afterHash: hunk.newText.length > MAX_PREVIEW_TEXT ? hashText(hunk.newText) : null,
          truncated: hunk.oldText.length > MAX_PREVIEW_TEXT || hunk.newText.length > MAX_PREVIEW_TEXT,
        },
      }
    }),
  }
}

function collectActors(
  actors: Array<VersionActorInput>,
  edits: Array<Pick<BufferedEdit, 'actorKind' | 'agentId' | 'userId'>>,
) {
  const actorByKey = new Map<string, ActorRef>()

  for (const actor of actors) {
    const ref = actorRefFromVersionActor(actor)
    if (ref) {
      actorByKey.set(actorKey(ref), ref)
    }
  }

  for (const edit of edits) {
    const ref = actorRefFromEdit(edit)
    if (ref) {
      actorByKey.set(actorKey(ref), ref)
    }
  }

  return Array.from(actorByKey.values())
}

function resolveHunkActor(
  hunk: DiffHunk,
  edits: Array<Pick<BufferedEdit, 'actorKind' | 'agentId' | 'fromPos' | 'newText' | 'oldText' | 'toPos' | 'userId'>>,
  actors: Array<ActorRef>,
) {
  if (actors.length === 1) {
    return actors[0]
  }

  const scoreByActor = new Map<string, { actor: ActorRef; score: number }>()

  for (const edit of edits) {
    const actor = actorRefFromEdit(edit)
    if (!actor) {
      continue
    }

    const score = scoreEditForHunk(edit, hunk)
    if (score <= 0) {
      continue
    }

    const key = actorKey(actor)
    const current = scoreByActor.get(key)
    scoreByActor.set(key, {
      actor,
      score: (current?.score ?? 0) + score,
    })
  }

  const ranked = Array.from(scoreByActor.values()).sort((left, right) => right.score - left.score)
  if (ranked.length === 0) {
    return null
  }

  const [first, second] = ranked
  return second && second.score === first.score ? null : first.actor
}

function scoreEditForHunk(
  edit: Pick<BufferedEdit, 'fromPos' | 'newText' | 'oldText' | 'toPos'>,
  hunk: DiffHunk,
) {
  let score = 0

  if (rangesOverlap(edit.fromPos, edit.toPos, hunk.beforeStart, hunk.beforeEnd)) {
    score += 2
  }
  if (textOverlaps(edit.oldText, hunk.oldText)) {
    score += 5
  }
  if (textOverlaps(edit.newText, hunk.newText)) {
    score += 5
  }

  return score
}

// Keep attribution optional for pathological line counts. The snapshot itself
// always contains the entire document, even when a comparison is incomplete.
const MAX_LINES = 100_000

function versionLines(text: string) {
  const lines = text.split(/\r?\n/, MAX_LINES + 1)
  if (lines.length > MAX_LINES) return null
  if (lines.at(-1) === '') lines.pop()
  return lines
}

function lineStarts(text: string, lines: string[]) {
  const offsets = new Uint32Array(lines.length + 1)
  for (let i = 1; i < lines.length; i++) offsets[i] = text.indexOf('\n', offsets[i - 1]) + 1
  offsets[lines.length] = text.length
  return offsets
}

function buildLineHunks(before: string, after: string): { exact: boolean; hunks: DiffHunk[] } {
  const left = versionLines(before)
  const right = versionLines(after)
  if (!left || !right) return { exact: false, hunks: [] }
  const { changes, exact } = lineChanges(left, right)
  const beforeOffsets = lineStarts(before, left)
  const afterOffsets = lineStarts(after, right)
  const hunks = changes.map<DiffHunk>(({ beforeStart, beforeEnd, afterStart, afterEnd }) => ({
    beforeStart: beforeOffsets[beforeStart],
    beforeEnd: beforeOffsets[beforeEnd],
    beforeStartLine: beforeStart + 1,
    beforeLineCount: beforeEnd - beforeStart,
    afterStart: afterOffsets[afterStart],
    afterEnd: afterOffsets[afterEnd],
    afterStartLine: afterStart + 1,
    afterLineCount: afterEnd - afterStart,
    kind: beforeStart === beforeEnd ? 'insert' : afterStart === afterEnd ? 'delete' : 'replace',
    oldText: left.slice(beforeStart, beforeEnd).join('\n'),
    newText: right.slice(afterStart, afterEnd).join('\n'),
  }))
  return { exact, hunks }
}

function actorRefFromVersionActor(actor: VersionActorInput): ActorRef | null {
  const kind = actor.kind ?? (actor.agentId ? 'agent' : 'user')
  if (kind === 'agent') {
    return actor.agentId ? { kind, id: actor.agentId } : null
  }

  return actor.userId ? { kind, id: actor.userId } : null
}

function actorRefFromEdit(edit: Pick<BufferedEdit, 'actorKind' | 'agentId' | 'userId'>): ActorRef | null {
  if (edit.actorKind === 'agent') {
    return edit.agentId ? { kind: 'agent', id: edit.agentId } : null
  }

  return edit.userId ? { kind: 'user', id: edit.userId } : null
}

function actorKey(actor: ActorRef) {
  return `${actor.kind}:${actor.id}`
}

function rangesOverlap(leftStart: number, leftEnd: number, rightStart: number, rightEnd: number) {
  return leftStart < rightEnd && rightStart < leftEnd
}

function textOverlaps(left: string, right: string) {
  const normalizedLeft = left.trim()
  const normalizedRight = right.trim()
  if (!normalizedLeft || !normalizedRight) {
    return false
  }

  if (normalizedLeft.length < MIN_TEXT_MATCH || normalizedRight.length < MIN_TEXT_MATCH) {
    return normalizedLeft === normalizedRight
  }

  return normalizedLeft.includes(normalizedRight) || normalizedRight.includes(normalizedLeft)
}

function previewText(value: string) {
  if (value.length <= MAX_PREVIEW_TEXT) return value
  const last = value.charCodeAt(MAX_PREVIEW_TEXT - 1)
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? MAX_PREVIEW_TEXT - 1 : MAX_PREVIEW_TEXT)
}

function hashText(value: string) {
  return createHash('sha256').update(value).digest('hex')
}
