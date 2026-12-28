import { z } from 'zod'

const identifier = z.string().regex(/^[A-Za-z0-9_-]+$/)
const resource = z.object({
  id: identifier,
  name: z.string(),
  type: z.enum(['folder', 'file', 'note']),
  workspaceId: identifier,
  parentFolderId: identifier.nullable(),
  role: z.string(),
  snippet: z.string().optional(),
})
const snapshot = z.object({
  note: resource.pick({ id: true, name: true, workspaceId: true }),
  mutationBase: z.object({ token: z.string(), revision: z.number() }),
  markdown: z.string(),
  blocks: z.array(z.object({ ref: z.string(), markdown: z.string() })),
})
export type Snapshot = z.infer<typeof snapshot>
export type Resource = z.infer<typeof resource>
export type AgentConfig = { origin: string; token: string; workspaceId?: string }

const requestError = z.object({
  code: z.string().regex(/^[a-z0-9_]{1,80}$/).optional(),
  error: z.string().min(1).max(512),
})

export class ClassyError extends Error {
  readonly status: number
  readonly code?: string

  constructor(status: number, body?: unknown) {
    const { data } = requestError.safeParse(body)
    const label = status === 409 ? 'Conflict' : 'Classy request failed'
    const details = data ? ' ' + data.error : ''
    const reason = data?.code ? ', ' + data.code : ''
    super(label + ' (HTTP ' + status + reason + ').' + details)
    this.status = status
    this.code = data?.code
  }
}

export function createClassyClient(config: AgentConfig) {
  const origin = new URL(config.origin)
  if (
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    !(
      origin.protocol === 'https:' ||
      (origin.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(origin.hostname))
    )
  ) {
    throw new Error('Use an HTTPS origin or a local Classy server.')
  }
  if (!/^clsy_agt_[\w-]+$/.test(config.token)) throw new Error('Set a Classy agent token.')
  const headers = new Headers({ Authorization: 'Bearer ' + config.token })
  if (config.workspaceId) headers.set('X-Workspace-Id', identifier.parse(config.workspaceId))
  async function request<T>(schema: z.ZodType<T>, path: string, body?: unknown): Promise<T> {
    const init: RequestInit = {
      headers: new Headers(headers),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    }
    if (body !== undefined) {
      init.method = 'POST'
      init.body = JSON.stringify(body)
      init.headers = { ...Object.fromEntries(headers), 'Content-Type': 'application/json' }
    }
    const response = await fetch(new URL('/api/agent/' + path, origin), init)
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => undefined)
      throw new ClassyError(response.status, body)
    }
    return schema.parse(await response.json())
  }
  const path = (note: string) => 'notes/' + identifier.parse(note)
  return {
    me: () =>
      request(
        z.object({ agent: z.object({ id: identifier, name: z.string() }), capabilities: z.array(z.string()) }),
        'me',
      ),
    list: (cursor?: string) =>
      request(
        z.object({ resources: z.array(resource), nextCursor: z.string().nullable() }),
        'resources' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
      ),
    search: (query: string) =>
      request(z.object({ results: z.array(resource) }), 'search?q=' + encodeURIComponent(query)),
    read: (note: string) => request(snapshot, path(note) + '/snapshot'),
    create: (content: string, parentFolderId?: string) => request(snapshot, 'notes', { content, parentFolderId }),
    replace: (note: string, baseToken: string, oldText: string, newText: string) =>
      request(z.object({ ok: z.literal(true), snapshot }), path(note) + '/edits', {
        baseToken,
        operations: [{ op: 'find_replace_in_doc', oldText, newText, occurrence: 'first' }],
      }),
    comment: (note: string, baseToken: string, quote: string, text: string) =>
      request(z.object({ ok: z.literal(true) }), path(note) + '/ops', {
        type: 'comment.add',
        baseToken,
        anchor: { quote },
        text,
      }),
  }
}
