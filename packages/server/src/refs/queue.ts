import { z } from 'zod'

import { jobs } from '@/db/app-schema'
import type { Transaction } from '@/db/operations'
import { rewrite } from '@/server/collab/protocol'
import { createQueuedJobRow } from '@/server/jobs/service'

export const renamePrefix = { note: 'refs.rename:', file: 'refs.file:', folder: 'refs.folder:' }
const change = z.object({ workspaceId: z.string(), actor: rewrite.shape.actor })
export const renamePayload = z.union([
  change.extend({ noteId: z.string(), name: z.string() }),
  change.extend({ fileId: z.string(), name: z.string() }),
  change.extend({ folderId: z.string() }),
])

// Supersede any earlier lease for the same entry in the path transaction.
// A title edit must keep the outbound repairs of a still-pending note move.
export async function queueRename(tx: Transaction, payload: z.input<typeof renamePayload>, moved = false) {
  const target = 'folderId' in payload ? { id: renamePrefix.folder + payload.folderId, type: 'refs.folder' }
    : 'fileId' in payload ? { id: renamePrefix.file + payload.fileId, type: 'refs.file' }
      : { id: renamePrefix.note + payload.noteId, type: moved ? 'refs.move' : 'refs.rename' }
  const job = createQueuedJobRow({ ...target, queue: 'refs', maxAttempts: 10, payload })
  await tx.insert(jobs).values(job).onConflictDoUpdate({
    target: jobs.id, set: { ...job, type: job.type === 'refs.rename' ? jobs.type : job.type },
  })
}
