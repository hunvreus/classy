import { recordCompletion } from './completion'
import { agentRequestScope } from './request-actor'
import { durations } from './consent'
import { verifyOAuthQueryParams } from '@better-auth/oauth-provider'
import { createHash } from 'node:crypto'
import { and, eq, gt, isNull, or } from 'drizzle-orm'
import { db } from '@/db'
import { oauthClient, oauthAccessToken, oauthConsent } from '@/db/auth-schema'
import { agents, agentTokens } from '@/db/app-schema'
import { getAuth } from '@/lib/auth'
import { ApiError } from '@/server/api-error'
import { listAccessibleWorkspacesForUser } from '@/server/workspace/view'
import {
  createPersonalAgentForUser,
  updateConnection,
  checkAgentRateLimit,
  contextForIdentity,
  type AgentContext,
} from './service'
import {
  applyAgentEdits,
  applyAgentOps,
  createAgentNote,
  getAgentMe,
  getAgentNoteSnapshot,
  listAgentResources,
  searchAgentResources,
} from './api'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import { ClassyError } from '../../../agent/src/client'
import { createTools } from '../../../agent/src/tools'

export function mcpResource() {
  return new URL('/api/mcp', process.env.BETTER_AUTH_URL ?? 'http://localhost:3000').href
}

export async function consentDetails(query: string, userId: string) {
  if (!(await verifyOAuthQueryParams(query, (await getAuth().$context).secret)))
    throw new ApiError(400, 'Invalid authorization request')
  const params = new URLSearchParams(query)
  const clientId = params.get('client_id')
  if (!clientId || params.getAll('client_id').length !== 1 || params.get('resource') !== mcpResource())
    throw new ApiError(400, 'Invalid resource')
  const client = await db.query.oauthClient.findFirst({ where: eq(oauthClient.clientId, clientId) })
  if (!client || client.disabled) throw new ApiError(400, 'Unknown client')
  const workspaces = await listAccessibleWorkspacesForUser(userId)
  return {
    clientId,
    name: client.name || 'MCP client',
    redirect: params.get('redirect_uri') ?? '',
    workspaces,
  }
}

export async function decideConsent(
  userId: string,
  headers: Headers,
  input: {
    query: string
    duration: string
    accept: boolean
    access: 'view' | 'edit'
    selectedWorkspaces: string[] | null
  },
) {
  const { clientId, name, workspaces } = await consentDetails(input.query, userId)
  const duration = durations.find((value) => value === input.duration)
  if (!duration) throw new ApiError(400, 'Invalid access duration')
  const days = duration === 'never' ? null : Number(duration)
  const ids = input.selectedWorkspaces
  if (input.accept && ids && (!ids.length || ids.some((id) => !workspaces.some((w) => w.id === id))))
    throw new ApiError(400, 'Choose a workspace')
  const response = await getAuth().handler(
    new Request(new URL('/api/auth/oauth2/consent', mcpResource()), {
      method: 'POST',
      headers: {
        cookie: headers.get('cookie') ?? '',
        origin: new URL(mcpResource()).origin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ accept: input.accept, oauth_query: input.query }),
    }),
  )
  if (!response.ok) throw new ApiError(400, 'Authorization failed')
  const { url } = (await response.json()) as { url: string }
  if (input.accept && new URL(url).searchParams.has('code')) {
    const existing = await db.query.agents.findFirst({
      where: and(
        eq(agents.ownerUserId, userId),
        eq(agents.oauthClientId, clientId),
        isNull(agents.revokedAt),
      ),
    })
    const scope = { access: input.access, selectedWorkspaces: ids }
    if (existing) await updateConnection(userId, existing.id, scope, { clientId, days })
    else
      await createPersonalAgentForUser(userId, {
        ...scope,
        oauthClientId: clientId,
        expiresInDays: days,
        name: name.trim().slice(0, 80).padEnd(2, '·'),
      })
  }
  return url
}

export async function hostedMcp(request: Request) {
  const raw = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]
  if (!raw) return null
  const hash = createHash('sha256').update(raw).digest('hex')
  const access = await db.query.oauthAccessToken.findFirst({
    where: and(
      eq(oauthAccessToken.token, hash),
      isNull(oauthAccessToken.revoked),
      gt(oauthAccessToken.expiresAt, new Date()),
    ),
  })
  if (!access?.userId || !access.resources?.includes(mcpResource()) || !access.scopes.includes('classy'))
    return null
  const [identity] = await db
    .select({ agent: agents, token: agentTokens })
    .from(agents)
    .innerJoin(agentTokens, eq(agentTokens.agentId, agents.id))
    .innerJoin(oauthClient, eq(oauthClient.clientId, agents.oauthClientId))
    .innerJoin(
      oauthConsent,
      and(eq(oauthConsent.clientId, oauthClient.clientId), eq(oauthConsent.userId, agents.ownerUserId)),
    )
    .where(
      and(
        or(isNull(oauthClient.disabled), eq(oauthClient.disabled, false)),
        eq(agents.ownerUserId, access.userId),
        eq(agents.oauthClientId, access.clientId),
        isNull(agents.revokedAt),
        isNull(agentTokens.revokedAt),
        gt(agentTokens.expiresAt, new Date().toISOString()),
      ),
    )
    .limit(1)
  if (!identity) return null
  checkAgentRateLimit(identity.token.id)
  await db
    .update(agentTokens)
    .set({ lastUsedAt: new Date().toISOString() })
    .where(eq(agentTokens.id, identity.token.id))
  const actor = { agentId: identity.agent.id, ownerUserId: identity.agent.ownerUserId }
  return agentRequestScope.run({ actor }, () =>
    serveTools(request, (workspaceId) => {
      async function run<T>(note: string | undefined, operation: (context: AgentContext) => Promise<T>) {
        const url = new URL(note ? '/api/agent/notes/' + note : '/api/agent/me', request.url)
        if (workspaceId) url.searchParams.set('workspaceId', workspaceId)
        try {
          return await operation(await contextForIdentity(new Request(url), identity))
        } catch (error) {
          if (error instanceof ApiError) throw new ClassyError(error.status, { error: error.message, code: error.code })
          throw error
        }
      }
      return {
        me: () => run(undefined, getAgentMe),
        read: note => run(note, context => getAgentNoteSnapshot(context, note)),
        list: cursor => run(undefined, context => listAgentResources(context, { cursor })),
        search: q => run(undefined, context => searchAgentResources(context, { q })),
        create: (content, parent) =>
          run(undefined, context => createAgentNote(context, { content, parentFolderId: parent ?? null })),
        replace: (note, baseToken, oldText, newText) => run(note, async context => {
          const result = await applyAgentEdits(context, note, {
            baseToken,
            operations: [{ op: 'find_replace_in_doc', oldText, newText, occurrence: 'first' }],
          })
          await recordCompletion(context, request, note, result.selection, 'Applied edits')
          return result
        }),
        comment: (note, baseToken, quote, text) => run(note, async context => {
          const result = await applyAgentOps(context, note, {
            baseToken,
            operations: [{ type: 'comment.add', anchor: { quote }, text }],
          })
          await recordCompletion(context, request, note, result.selection, 'Updated comments')
          return result
        }),
      }
    }),
  )
}

async function serveTools(request: Request, clientFor: Parameters<typeof createTools>[0]) {
  const server = createTools(clientFor)
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  try {
    await server.connect(transport)
    return await transport.handleRequest(request)
  } finally {
    await server.close()
  }
}
