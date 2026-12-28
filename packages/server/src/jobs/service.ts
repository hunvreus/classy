import type { Transaction } from '@/db/operations'
import { and, eq, exists, gt, gte, inArray, lte, sql, type SQL } from 'drizzle-orm'

import { db, transactionAt } from '@/db'
import { exportArtifacts, imports, jobs, type JobPayload } from '@/db/app-schema'

export type JobQueue = 'exports' | 'imports' | 'email' | 'cleanup' | 'refs'
export type JobRow = typeof jobs.$inferSelect

type EnqueueJobInput = {
  id?: string
  maxAttempts?: number
  payload: JobPayload
  priority?: number
  queue: JobQueue
  runAt?: string
  type: string
}

const DEFAULT_LOCK_MS = 5 * 60 * 1000

/**
 * Builds a queued job row for insertion.
 * Side effects: none.
 */
export function createQueuedJobRow(input: EnqueueJobInput) {
  const now = new Date().toISOString()
  return {
    id: input.id ?? crypto.randomUUID(),
    queue: input.queue,
    type: input.type,
    status: 'queued',
    payload: input.payload,
    priority: input.priority ?? 0,
    attempts: 0,
    maxAttempts: input.maxAttempts ?? 3,
    runAt: input.runAt ?? now,
    lockedBy: null,
    lockedUntil: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
  } satisfies JobRow
}

// A crashed worker cannot call failJob. Close its last attempt and any
// unfinished artifact together, leaving successfully published results alone.
async function expireFinalAttempts(queues: JobQueue[], now: string) {
  const expired = and(
    inArray(jobs.queue, queues),
    eq(jobs.status, 'running'),
    lte(jobs.lockedUntil, now),
    gte(jobs.attempts, jobs.maxAttempts),
  )
  if (!await db.query.jobs.findFirst({ where: expired, columns: { id: true } })) return

  const error = 'Worker lease expired on the final attempt'
  const failure = { status: 'failed', updatedAt: now, finishedAt: now }
  await db.transaction(async (tx) => {
    const ids = tx.select({ id: jobs.id }).from(jobs).where(expired)
    for (const table of [exportArtifacts, imports]) {
      await tx.update(table)
        .set({ ...failure, error })
        .where(and(inArray(table.jobId, ids), inArray(table.status, ['queued', 'running'])))
    }
    await tx.update(jobs)
      .set({ ...failure, lastError: error, lockedBy: null, lockedUntil: null })
      .where(expired)
  })
}

/**
 * Claims one queued or stale-running job using row locks.
 * Side effects: marks the returned job as running and owned by `workerId`.
 */
export async function claimJob(input: { id?: string; lockMs?: number; queues: Array<JobQueue>; workerId: string }) {
  if (input.queues.length === 0) {
    return null
  }

  const now = new Date()
  const nowIso = now.toISOString()
  const lockUntil = new Date(now.getTime() + (input.lockMs ?? DEFAULT_LOCK_MS)).toISOString()
  if (!input.id) await expireFinalAttempts(input.queues, nowIso)
  const [claimed] = await db
    .update(jobs)
    .set({
      status: 'running',
      attempts: sql`${jobs.attempts} + 1`,
      lockedBy: input.workerId,
      lockedUntil: lockUntil,
      updatedAt: nowIso,
    })
    .where(
      sql`${jobs.id} = (
      select ${jobs.id}
      from ${jobs}
      where ${jobs.queue} in (${sql.join(
        input.queues.map((queue) => sql`${queue}`),
        sql`, `,
      )})
        ${input.id ? sql`and ${jobs.id} = ${input.id}` : sql.empty()}
        and (
          (${jobs.status} = 'queued' and ${jobs.runAt} <= ${nowIso})
          or (${jobs.status} = 'running' and ${jobs.attempts} < ${jobs.maxAttempts} and ${jobs.lockedUntil} <= ${nowIso})
        )
      order by ${jobs.priority} desc, ${jobs.runAt} asc, ${jobs.createdAt} asc
      limit 1
  )`,
    )
    .returning()

  return claimed ?? null
}

/**
 * Marks a job complete.
 * Side effects: updates one job row.
 */
export async function completeJob(job: JobRow) {
  // Reference repairs have no public job history. Keep only pending or failed work.
  if (job.queue === 'refs') {
    await db.delete(jobs).where(ownsLease(job))
    return
  }
  const now = new Date().toISOString()
  await db
    .update(jobs)
    .set({
      status: 'done',
      lockedBy: null,
      lockedUntil: null,
      updatedAt: now,
      finishedAt: now,
    })
    .where(ownsLease(job))
}

/**
 * Marks a job failed or schedules a retry with exponential backoff and jitter.
 * Side effects: updates one job row.
 */
export async function failJob(job: JobRow, error: unknown) {
  const now = new Date()
  const message = error instanceof Error ? error.message : String(error)
  const exhausted = job.attempts >= job.maxAttempts
  const delayMs = retryDelayMs(job.attempts)

  await db
    .update(jobs)
    .set({
      status: exhausted ? 'failed' : 'queued',
      lockedBy: null,
      lockedUntil: null,
      lastError: message.slice(0, 1000),
      runAt: exhausted ? job.runAt : new Date(now.getTime() + delayMs).toISOString(),
      updatedAt: now.toISOString(),
      finishedAt: exhausted ? now.toISOString() : null,
    })
    .where(ownsLease(job))
}

export async function renewLease(job: JobRow) {
  const now = Date.now()
  const [updated] = await db
    .update(jobs)
    .set({
      lockedUntil: new Date(now + DEFAULT_LOCK_MS).toISOString(),
      updatedAt: new Date(now).toISOString(),
    })
    .where(ownsLease(job))
    .returning({ id: jobs.id })
  return Boolean(updated)
}

function retryDelayMs(attempts: number) {
  const base = Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 30 * 60_000)
  return base + Math.floor(Math.random() * 5_000)
}

// A reclaimed job can still have an earlier worker finishing in the background.
type LeaseOwner = Pick<JobRow, 'id' | 'lockedBy' | 'attempts'>

function ownsLease(job: LeaseOwner) {
  if (!job.lockedBy) throw new Error('Missing job lease')
  return and(
    eq(jobs.id, job.id),
    eq(jobs.status, 'running'),
    gt(jobs.lockedUntil, sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`),
    eq(jobs.lockedBy, job.lockedBy),
    eq(jobs.attempts, job.attempts),
  )
}

export type JobLease = JobRow & { signal?: AbortSignal }

export function leaseExists(job: LeaseOwner) {
  return exists(db.select({ id: jobs.id }).from(jobs).where(ownsLease(job)))
}

// Lock the claim in the same transaction as the side effect, including on retries by the same worker.
export async function leasedWrite<T>(job: JobLease | undefined, write: (tx: Transaction) => Promise<T>, basis?: SQL) {
  job?.signal?.throwIfAborted()
  const lease = job && ownsLease(job)
  const apply = async (tx: Transaction) => {
    if (lease) {
      const [owned] = await tx.select({ id: jobs.id }).from(jobs).where(lease)
      if (!owned) throw new Error('Job lease lost')
    }
    return write(tx)
  }
  if (!basis) return db.transaction(apply)
  // A compact document check replaces read replay, including the lease read.
  const guard = job ? sql`json_array(${basis}, ${leaseExists(job)})` : basis
  return transactionAt(sql`select ${guard} as revision`, apply)
}

export async function checkLease(job?: JobLease) {
  job?.signal?.throwIfAborted()
  if (job && !(await db.query.jobs.findFirst({ where: ownsLease(job), columns: { id: true } })))
    throw new Error('Job lease lost')
}

export async function processJob(job: JobRow, perform: (job: JobLease) => Promise<void>) {
  const controller = new AbortController()
  const heartbeat = setInterval(() => {
    void renewLease(job)
      .then((owned) => {
        if (!owned) {
          controller.abort()
          clearInterval(heartbeat)
        }
      })
      .catch((error) => console.error('[worker] lease renewal failed', { id: job.id, error }))
  }, 60_000)
  try {
    await perform({ ...job, signal: controller.signal })
    if (!controller.signal.aborted) await completeJob(job)
  } catch (error) {
    if (controller.signal.aborted) return
    console.error('[worker] job failed', { error, id: job.id, type: job.type })
    await failJob(job, error)
  } finally {
    clearInterval(heartbeat)
  }
}
