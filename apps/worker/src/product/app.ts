import { checkOrigin, normalizeOrigin } from '@/server/http/origin'
import { Hono } from 'hono'
import { invalidationTargets } from './connections'
import { drainJobs } from '@/server/jobs/runner'
import { deployment } from '@/server/deployment'
import { createApi } from '@/server/http/app'
import { registerCollabHooks } from '@/server/collab/invalidation'
import { openWatch } from '@/server/drive/watch'
import { handleApiError } from '@/server/api'
import { createTreeApi } from '@/server/drive/sync'
import { ApiError } from '@/server/api-error'
import { id, type Revision } from '../../../../packages/contracts/drive'
import { confirmRewrite } from './document'
import { bindings } from './bindings'
export { Topic } from './topic'
export { Document } from './document'
export { EditorAccess } from './editor-access'

function room(file: string) {
  return bindings.DOCUMENTS.getByName(file)
}

async function internal<T>(action: string, file: string, body?: unknown): Promise<T> {
  const response = await room(file).fetch('https://internal/internal/' + action + '/' + file, {
    method: 'POST', body: JSON.stringify(body ?? null),
  })
  if (!response.ok) throw new Error('Document request failed')
  return response.status === 204 ? undefined as T : response.json<T>()
}

async function forEachRoom(
  input: { workspaceId?: string; noteIds?: string[] }, visit: (file: string) => Promise<void>,
) {
  const files = await invalidationTargets(input)
  for (let i = 0; i < files.length; i += 16) {
    await Promise.all(files.slice(i, i + 16).map(visit))
  }
}

registerCollabHooks({
  rewrite: async input => confirmRewrite(await internal('rewrite', input.noteId, input)),
  checkpoint: input => forEachRoom(input, file => internal('checkpoint', file, { closeEditors: input.closeEditors })),
  presence: payload => internal('presence', payload.noteId, payload),
  agents: file => internal('agents', file),
  state: (file, includeState) => internal('state', file, { includeState }),
  invalidate: input => forEachRoom(input, file =>
    internal<void>('invalidate', file, input.userIds).catch(error => console.warn('Socket invalidation failed', error))),
})

const app = new Hono()
app.use('/api/sync/*', checkOrigin)
app.get('/api/sync/watch', async c => {
  if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') return c.body(null, 426)
  try {
    const watch = await openWatch(c.req.header('authorization'))
    const topic = bindings.EVENTS.getByName('classy_workspace_events:' + watch.workspace)
    return await topic.fetch('https://topic/drive', {
      headers: { Upgrade: 'websocket', 'X-Drive-Watch': JSON.stringify(watch) },
    })
  } catch (error) {
    return handleApiError(error, { request: c.req.raw })
  }
})
app.get('/notes/:file', async c => {
  if (c.req.header('upgrade')?.toLowerCase() !== 'websocket' ||
      c.req.header('origin') !== normalizeOrigin(process.env.BETTER_AUTH_URL) || !id.safeParse(c.req.param('file')).success) {
    return c.body(null, 403)
  }
  return room(c.req.param('file')).fetch(c.req.raw)
})
// Only document operations need a per-file queue. Tree requests use D1 and R2 directly.
app.all('/api/sync/files/:file/*', c => {
  const file = c.req.param('file')
  if (!id.safeParse(file).success) return c.body(null, 400)
  return room(file).fetch(c.req.raw)
})
app.route('/api/sync', createTreeApi(async (file, _device, authorization) => {
  const response = await room(file).fetch('https://internal/api/sync/files/' + file + '/history/1', {
    headers: { authorization },
  })
  if (!response.ok) throw new ApiError(response.status, 'Could not recover the initial revision')
  return response.json<Revision>()
}))
app.route('/', createApi())
export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledController) {
    const time = new Date(event.scheduledTime)
    await Promise.all([drainJobs(10, time.getUTCMinutes() === 0), deployment.scheduled?.(time)])
  },
}
