import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

type WorkerHeartbeatOptions = {
  filePath?: string | null
  intervalMs?: number
  onError?: (error: unknown) => void
  write?: (filePath: string, now?: Date) => Promise<void>
}

export function resolveWorkerHeartbeatPath(value = process.env.WORKER_HEALTH_FILE) {
  const resolved = value?.trim()
  return resolved ? resolved : null
}

export async function writeWorkerHeartbeat(filePath: string, now = new Date()) {
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, `${now.toISOString()}\n`, 'utf8')
}

export function startWorkerHeartbeat({
  filePath = resolveWorkerHeartbeatPath(),
  intervalMs = Number(process.env.WORKER_HEARTBEAT_INTERVAL_MS ?? 10_000),
  onError = () => undefined,
  write = writeWorkerHeartbeat,
}: WorkerHeartbeatOptions = {}) {
  if (!filePath) {
    return () => undefined
  }

  const beat = () => {
    void write(filePath).catch(onError)
  }

  beat()
  const timer = setInterval(beat, intervalMs)
  timer.unref?.()

  return () => clearInterval(timer)
}
