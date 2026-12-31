import { existsSync } from 'node:fs'
import type { Socket } from 'node:net'
import { config } from 'dotenv'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { collabEndpoint } from '@/server/collab/room'
import { migrate } from './migrate'
import { volume } from './storage'

if (!existsSync('packages/server/db/migrations')) {
  throw new Error('Missing packages/server/db/migrations. Run the server from the Classy root directory.')
}
config({ path: ['.env.local', '.env'], quiet: true })
const root = resolve(process.env.CLASSY_VOLUME ?? '.data/classy')
const disk = volume(root)
const file = join(root, 'directory.sqlite')
migrate(file)
const appUrl = process.env.BETTER_AUTH_URL ?? 'http://localhost:' + (process.env.PORT ?? 3000)
const internalPort = Number(process.env.COLLAB_WS_PORT ?? 1234)
Object.assign(process.env, {
  DATABASE_URL: pathToFileURL(file).href,
  APP_STORAGE_LOCAL_ROOT: root,
  COLLAB_WS_HOST: '127.0.0.1',
  COLLAB_INTERNAL_URL: 'http://127.0.0.1:' + internalPort,
  COLLAB_WS_URL: collabEndpoint(appUrl),
})

// Load services only after acquiring the volume and applying migrations.
const { closeDatabase } = await import('@/db')
const { handleUpgrade, shutdown, readActiveState, checkpointForSync } = await import('@/server/collab/runtime')
const { runJobs } = await import('@/server/jobs/runner')
const { deployment } = await import('@/server/deployment')
const { startSite } = await import('@/server/http/site')
const { createSyncApi } = await import('@/server/drive/sync')
const { syncWatch } = await import('./sync-watch')
const watch = syncWatch()
const server = startSite(createSyncApi(disk, {
  checkpoint: checkpointForSync,
  async liveText(noteId) {
    const state = await readActiveState(noteId)
    return state.status === 'active' ? state.content : undefined
  },
}))
// Persistent event streams otherwise keep server.close() waiting after the editor has flushed.
const eventStreams = new Set<() => void>()
server.on('request', (request, response) => {
  const path = request.url?.split('?', 1)[0] ?? ''
  if (path !== '/api/events' && !/^\/api\/agent\/notes\/[^/]+\/events\/stream$/.test(path)) return
  const close = () => response.destroy()
  eventStreams.add(close)
  response.once('close', () => eventStreams.delete(close))
})
server.on('upgrade', (request, socket, head) => {
  if (request.url?.split('?', 1)[0] === '/api/sync/watch') {
    void watch.upgrade(request, socket, head).catch(() => socket.destroy())
    return
  }
  void handleUpgrade(request, socket, head).catch(() => socket.destroy())
})
export const listening = server.listening
  ? Promise.resolve()
  : new Promise<void>(resolve => server.once('listening', resolve))

// Proxies can retain upgraded connections outside Node's HTTP idle pool.
const sockets = new Set<Socket>()
server.on('connection', socket => {
  sockets.add(socket)
  // Leaving the editor can reset a connection after HTTP detaches its error handler.
  socket.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ECONNRESET' && error.code !== 'EPIPE') {
      console.warn('[server] Connection closed', error.code)
    }
    socket.destroy()
  })
  socket.once('close', () => sockets.delete(socket))
})
const controller = new AbortController()
deployment.start?.()
const jobs = runJobs(controller.signal)

async function drain(signal: string) {
  watch.close()
  const drained = new Promise<void>(resolve => server.close(() => resolve()))
  for (const close of eventStreams) close()
  const tasks = await Promise.allSettled([jobs, shutdown(signal)])

  const timeout = setTimeout(() => {
    for (const socket of sockets) socket.destroy()
  }, process.send && process.env.NODE_ENV === 'development' ? 0 : 10_000)
  await drained
  clearTimeout(timeout)
  try {
    await closeDatabase()
  } finally {
    disk.close()
  }
  const failures = tasks.flatMap(task => task.status === 'rejected' ? [task.reason] : [])
  if (failures.length) throw new AggregateError(failures, 'Server drain failed')
}

function stop(signal: string) {
  if (controller.signal.aborted) return
  // Bound the entire shutdown, including room checkpoints, inside Compose's 60s grace period.
  setTimeout(() => {
    console.error('[server] Shutdown timed out')
    process.exit(1)
  }, 55_000)
  controller.abort()
  void drain(signal).then(() => process.exit(0), error => {
    console.error('[server] Shutdown failed', error)
    process.exit(1)
  })
}

void jobs.catch(() => stop('job runner failed'))
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop(signal))
