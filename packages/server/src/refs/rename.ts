import { noteShortestAliases } from '@classy/contracts/workspace-links'

import { claimJob, processJob, type JobLease } from '@/server/jobs/service'
import { listFolderTargets } from './indexing'
import { renamePayload, renamePrefix } from './queue'
import { reconcileTargetRefs } from './service'

// Try immediately after commit. The scheduled runner owns recovery when
// the commit response, this callback, or its lease is lost.
export async function runPendingRename(kind: keyof typeof renamePrefix, id: string) {
  const job = await claimJob({ id: renamePrefix[kind] + id, queues: ['refs'], workerId: crypto.randomUUID() })
  if (job) await processJob(job, repairRename)
}

export async function repairRename(job: JobLease) {
  const payload = renamePayload.parse(job.payload)
  const { actor, workspaceId } = payload
  if ('folderId' in payload) {
    const targets = await listFolderTargets(workspaceId, payload.folderId)
    if (!targets.aliases.length) return
    return reconcileTargetRefs({ actor, workspaceId, ...targets, sourcesMoved: true, job })
  }
  if ('fileId' in payload) {
    return reconcileTargetRefs({ actor, workspaceId, fileIds: [payload.fileId], aliases: [payload.name], job })
  }
  await reconcileTargetRefs({
    actor, workspaceId, noteIds: [payload.noteId], aliases: noteShortestAliases(payload.name),
    sourcesMoved: job.type === 'refs.move', job,
  })
}
