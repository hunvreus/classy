import { noteShortestAliases } from '@classy/contracts/workspace-links'
import { z } from 'zod'

import { jobs, type notes } from '@/db/app-schema'
import type { Transaction } from '@/db/operations'
import type { ActorRef } from '@/server/actors'
import { rewrite } from '@/server/collab/protocol'
import { claimJob, createQueuedJobRow, processJob, type JobLease } from '@/server/jobs/service'
import { reconcileTargetRefs } from './service'

export const renamePrefix = 'refs.rename:'
const payload = z.object({
  workspaceId: z.string(), noteId: z.string(), name: z.string(), actor: rewrite.shape.actor,
})

// Keep one repair per target. A later title supersedes any earlier lease,
// while each inbound reference still identifies the original note by ID.
export async function queueRename(
  tx: Transaction, note: Pick<typeof notes.$inferSelect, 'id' | 'name' | 'workspaceId'>, actor: ActorRef,
  moved = false,
) {
  const job = createQueuedJobRow({
    id: renamePrefix + note.id,
    queue: 'refs', type: moved ? 'refs.move' : 'refs.rename', maxAttempts: 10,
    payload: { workspaceId: note.workspaceId, noteId: note.id, name: note.name, actor },
  })
  // A title edit must not discard the outbound links of a still-pending move.
  await tx.insert(jobs).values(job).onConflictDoUpdate({
    target: jobs.id, set: { ...job, type: moved ? job.type : jobs.type },
  })
}

// Try immediately after leaving the room writer. The scheduled runner owns
// recovery when the commit response, this callback, or its lease is lost.
export async function runPendingRename(noteId: string) {
  const job = await claimJob({ id: renamePrefix + noteId, queues: ['refs'], workerId: crypto.randomUUID() })
  if (job) await processJob(job, repairRename)
}

export async function repairRename(job: JobLease) {
  const { actor, workspaceId, noteId, name } = payload.parse(job.payload)
  await reconcileTargetRefs({
    actor, workspaceId, noteIds: [noteId], aliases: noteShortestAliases(name),
    sourcesMoved: job.type === 'refs.move', job,
  })
}
