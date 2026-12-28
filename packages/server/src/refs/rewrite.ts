import type { notes, refs } from '@/db/app-schema'
import { checkLease, type JobLease } from '@/server/jobs/service'
import { commitCheckpoint } from '@/server/collab/checkpoint'
import type { ActorRef } from '@/server/actors'
import { ApiError } from '@/server/api-error'
import { applyRefRewriteToActiveCollabDoc, type Rewrite } from '@/server/collab/invalidation'
import { recordEvent } from '@/server/events/service'
import { reindexSources } from './indexing'

type Change = Rewrite['replacements'][number] & {
  ref?: Pick<typeof refs.$inferSelect, 'kind' | 'targetId' | 'targetType'>
}

// The move has already committed. If a room cannot confirm ownership,
// leave this source untouched and continue with the remaining sources.
async function rewriteLiveSource(input: Rewrite) {
  try {
    return (await applyRefRewriteToActiveCollabDoc(input)).status
  } catch (error) {
    if (error instanceof ApiError && error.status !== 503) throw error
    console.warn('Live link rewrite unavailable', { noteId: input.noteId, error })
    return 'unavailable'
  }
}

// Both the Node fallback and an idle Durable Object commit against the
// source revision the planner read, without creating an unguarded room edit.
export async function rewriteStoredSource(input: Rewrite): Promise<'applied' | 'conflict'> {
  const { actor, noteId, source, replacements, expectedContent, lease } = input
  if (!source || expectedContent === undefined) throw new Error('Missing link source revision')
  const saved = await commitCheckpoint({
    kind: 'rewrite', actor, lease, replacements,
    base: { ...source, id: noteId, content: expectedContent },
    content: applyReplacements(expectedContent, replacements),
  })
  return saved ? 'applied' : 'conflict'
}

export async function applyNoteRewrite(
  actor: ActorRef,
  note: typeof notes.$inferSelect,
  reason: string,
  changes: Change[],
  job?: JobLease,
) {
  const replacements = changes.map(({ from, to, oldText, newText }) => ({ from, to, oldText, newText }))
  const lease = job?.lockedBy ? { id: job.id, lockedBy: job.lockedBy, attempts: job.attempts } : undefined
  const input = {
    actor, noteId: note.id, expectedContent: note.content, replacements, lease,
    source: { name: note.name, updatedAt: note.updatedAt },
  }
  const live = note.locked ? 'conflict' : await rewriteLiveSource(input)
  if (live === 'unavailable' && job) return 'unavailable'
  const status = live === 'inactive' ? await rewriteStoredSource(input) : live
  const conflict = status !== 'applied'
  if (conflict) {
    // Re-resolve the unchanged text only for a definitive conflict. A lost
    // lease must leave both the index and reporting to the new worker.
    await checkLease(job)
    await reindexSources(note.workspaceId, [note.id], job)
  }
  await recordEvent({
    actor,
    workspaceId: note.workspaceId,
    type: conflict ? 'ref.rewrite_conflict' : 'ref.rewritten',
    resource: { type: 'note', id: note.id },
    data: {
      reason,
      ...(live === 'unavailable' && { cause: live }),
      replacements: changes.map(({ ref, oldText, newText }) => ({
        oldHref: oldText, newHref: newText,
        ...(ref && { kind: ref.kind, targetId: ref.targetId, targetType: ref.targetType }),
      })),
    },
  })
  return status
}

// parseRefs provides ordered, non-overlapping source ranges.
export function applyReplacements(content: string, changes: Array<{ from: number; to: number; newText: string }>) {
  const parts: string[] = []
  let start = 0
  for (const { from, to, newText } of changes) {
    if (from < start) throw new Error('Overlapping link destinations')
    parts.push(content.slice(start, from), newText)
    start = to
  }
  parts.push(content.slice(start))
  return parts.join('')
}
