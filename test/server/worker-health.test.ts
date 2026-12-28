import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { resolveWorkerHeartbeatPath, startWorkerHeartbeat, writeWorkerHeartbeat } from '@/server/worker-health'

const cleanupPaths: Array<string> = []

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(cleanupPaths.splice(0).map((path) => rm(path, { force: true, recursive: true })))
})

describe('worker health', () => {
  it('resolves blank heartbeat paths to null', () => {
    expect(resolveWorkerHeartbeatPath('')).toBeNull()
    expect(resolveWorkerHeartbeatPath('   ')).toBeNull()
    expect(resolveWorkerHeartbeatPath('/tmp/classy-worker-heartbeat')).toBe('/tmp/classy-worker-heartbeat')
  })

  it('writes a heartbeat timestamp', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'classy-worker-health-'))
    cleanupPaths.push(dir)
    const filePath = join(dir, 'heartbeat')

    await writeWorkerHeartbeat(filePath, new Date('2026-06-18T06:00:00.000Z'))

    await expect(readFile(filePath, 'utf8')).resolves.toBe('2026-06-18T06:00:00.000Z\n')
  })

  it('keeps writing heartbeat updates until stopped', async () => {
    vi.useFakeTimers()
    const write = vi.fn(async () => undefined)

    const stop = startWorkerHeartbeat({
      filePath: '/tmp/classy-worker-heartbeat',
      intervalMs: 100,
      write,
    })

    expect(write).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(250)
    expect(write).toHaveBeenCalledTimes(3)

    stop()
    await vi.advanceTimersByTimeAsync(250)
    expect(write).toHaveBeenCalledTimes(3)
  })
})
