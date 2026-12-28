import { setTimeout as sleep } from 'node:timers/promises'
import { repairRename } from '@/server/refs/rename'
import { deliverNotification } from '@/server/notifications/delivery'
import { cleanupNoteViews } from '@/server/workspace/note-views'
import { cleanupExpiredExports, isExportJobPayload, performExportJob } from '@/server/exports/service'
import { cleanupFiles } from '@/server/files/cleanup'
import { cleanupImportObjects, isImportJobPayload, performImportJob } from '@/server/imports/service'
import {
  claimJob,
  processJob,
  type JobLease,
  type JobQueue,
} from '@/server/jobs/service'
import { startWorkerHeartbeat } from '@/server/worker-health'
import { cleanupDeletedWorkspaceContent } from '@/server/workspace/cleanup'

const queues = parseQueues(process.env.WORKER_QUEUES ?? 'exports,imports,email,cleanup,refs')
const idleDelayMs = Number(process.env.WORKER_IDLE_DELAY_MS ?? 2_000)
const cleanupIntervalMs = Number(process.env.EXPORT_CLEANUP_INTERVAL_MS ?? 60 * 60 * 1000)

let lastCleanupAt = 0

export async function runJobs(signal: AbortSignal) {
  const workerId = crypto.randomUUID()
  console.log(`[worker] started ${workerId} queues=${queues.join(',')}`)
  const stopHeartbeat = startWorkerHeartbeat({
    onError: (error) => console.error('[worker] heartbeat failed', error),
  })

  try {
    while (!signal.aborted) {
      await maybeCleanup()
      if (signal.aborted) break
      const job = await claimJob({ queues, workerId })
      if (job) {
        // Finish a lease we already acquired, even when shutdown races the claim.
        await processJob(job, performJob)
      } else {
        await sleep(idleDelayMs, undefined, { signal }).catch(error => {
          if (!signal.aborted) throw error
        })
      }
    }
  } finally {
    stopHeartbeat()
    console.log('[worker] stopped')
  }
}

export async function drainJobs(limit: number, cleanup: boolean) {
  const workerId = crypto.randomUUID()
  if (cleanup) await maybeCleanup()
  for (let i = 0; i < limit; i++) {
    const job = await claimJob({queues,workerId})
    if (!job) return
    await processJob(job, performJob)
  }
}

async function performJob(job: JobLease) {
  if (job.type === 'refs.rename' || job.type === 'refs.move') return repairRename(job)
  if (job.type === 'notification.deliver') return deliverNotification(job)

  if (job.type === 'export.create') {
    if (!isExportJobPayload(job.payload)) {
      throw new Error('Invalid export job payload')
    }
    await performExportJob(job.payload, { job, finalAttempt: job.attempts >= job.maxAttempts })
    return
  }

  if (job.type === 'exports.cleanup') {
    await cleanupExpiredExports(undefined, job)
    return
  }

  if (job.type === 'import.create') {
    if (!isImportJobPayload(job.payload)) {
      throw new Error('Invalid import job payload')
    }
    await performImportJob(job.payload, { job, finalAttempt: job.attempts >= job.maxAttempts })
    return
  }

  throw new Error(`Unknown job type: ${job.type}`)
}

async function maybeCleanup() {
  if (!queues.includes('cleanup')) {
    return
  }
  const now = Date.now()
  if (now - lastCleanupAt < cleanupIntervalMs) {
    return
  }
  lastCleanupAt = now
  await cleanupExpiredExports().catch((error) => {
    console.error('[worker] export cleanup failed', error)
  })
  await cleanupImportObjects().catch((error) => {
    console.error('[worker] import cleanup failed', error)
  })
  await cleanupFiles().catch((error) => {
    console.error('[worker] file cleanup failed', error)
  })
  await cleanupNoteViews().catch((error) => {
    console.error('[worker] note view cleanup failed', error)
  })
  await cleanupDeletedWorkspaceContent().catch((error) => {
    console.error('[worker] deleted content cleanup failed', error)
  })
}

function parseQueues(value: string): Array<JobQueue> {
  return value
    .split(',')
    .map((queue) => queue.trim())
    .filter(
      (queue): queue is JobQueue =>
        queue === 'exports' || queue === 'imports' || queue === 'email' || queue === 'cleanup' || queue === 'refs',
    )
}
