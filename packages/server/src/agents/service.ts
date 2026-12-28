import type { Transaction } from '@/db/operations'
import { inList } from '@/db/lists'
import { deployment } from '@/server/deployment'
import { and, eq, gt, isNotNull, isNull } from 'drizzle-orm'
import { createHash, randomBytes } from 'node:crypto'

import { db } from '@/db'
import { agents, agentTokens, files, notes, members, shares, workspaceConnections, workspaces } from '@/db/app-schema'
import { assertUserActive, assertWorkspaceActive } from '@/server/admin/service'
import { recordAgentRequestActor } from '@/server/agents/request-actor'
import { user,oauthAccessToken,oauthRefreshToken,oauthConsent } from '@/db/auth-schema'
import {
  AGENT_ACCESS_LEVELS,
  hasRequiredAccess,
  type AgentAccessLevel,
} from '@/lib/workspace/access'
import { ApiError } from '@/server/api-error'
import { listFolderAncestors, requireFolderAccess, requireWorkspaceMembership, type ResourceType } from '@/server/workspace/permissions'

export type AgentRole = AgentAccessLevel

export type AgentContext = {
  agent: typeof agents.$inferSelect & { workspaceId: string }
  token: typeof agentTokens.$inferSelect
  grants: AgentGrant[]
}

type AgentGrant = {
  workspaceId: string
  scopeType: 'workspace' | ResourceType
  scopeId: string | null
  role: AgentRole
}

const neverExpires='9999-12-31T23:59:59.999Z'
function connectionExpiration(days:number|null){
  return days===null?neverExpires:new Date(Date.now()+normalizeExpiresInDays(days)*86_400_000).toISOString()
}
const TOKEN_PREFIX = 'clsy_agt_'
const MAX_EXPIRES_IN_DAYS = 365
const AGENT_RATE_LIMIT_WINDOW_MS = 60_000
export const AGENT_RATE_LIMIT_MAX = 120
let sweepAfter = 0
const rateBuckets = new Map<string, { count: number; resetAt: number }>()

export function isAgentRequest(request: Request) {
  return (request.headers.get('authorization') ?? '').startsWith(`Bearer ${TOKEN_PREFIX}`)
}

/**
 * Authenticates a bearer token and enforces a small in-process rate limit.
 * Side effects: updates token last-used timestamp.
 */
export async function requireAgentIdentity(request: Request) {
  const header = request.headers.get('authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : ''
  if (!token.startsWith(TOKEN_PREFIX)) {
    throw new ApiError(401, 'Agent token required')
  }

  const tokenRow = await db.query.agentTokens.findFirst({
    where: and(eq(agentTokens.tokenHash, hashToken(token)), isNull(agentTokens.revokedAt)),
  })
  if (!tokenRow || tokenRow.expiresAt <= new Date().toISOString()) {
    throw new ApiError(401, 'Agent token expired or revoked')
  }

  checkAgentRateLimit(tokenRow.id)

  const agent = await db.query.agents.findFirst({
    where: and(eq(agents.id, tokenRow.agentId), isNull(agents.revokedAt)),
  })
  if (!agent || agent.oauthClientId) {
    throw new ApiError(401, 'Agent token expired or revoked')
  }

  await assertUserActive(agent.ownerUserId)
  recordAgentRequestActor({ agentId: agent.id, ownerUserId: agent.ownerUserId })
  await db.update(agentTokens).set({ lastUsedAt: new Date().toISOString() }).where(eq(agentTokens.id, tokenRow.id))
  return { agent, token: tokenRow }
}

export async function requireAgentContext(request: Request): Promise<AgentContext> {
  return contextForIdentity(request, await requireAgentIdentity(request))
}

export async function contextForIdentity(
  request: Request,
  { agent, token }: Awaited<ReturnType<typeof requireAgentIdentity>>,
): Promise<AgentContext> {
  const grants = await getAgentGrants(agent)
  if (!grants.length) throw new ApiError(404, 'Workspace not found')

  const workspaceId = await resolveAgentWorkspace(request, agent, grants)
  const lastUsedAt = new Date().toISOString()
  const connect = (tx: Pick<typeof db, 'insert'>) =>
    tx.insert(workspaceConnections)
      .values({ workspaceId, agentId: agent.id, lastUsedAt })
      .onConflictDoUpdate({
        target: [workspaceConnections.workspaceId, workspaceConnections.agentId],
        set: { lastUsedAt },
        setWhere: isNull(workspaceConnections.blockedAt),
      })
  const checkCapacity = deployment.checkCapacity
  if (checkCapacity) {
    await db.transaction(async tx => {
      const [blocked] = await tx.select({ id: workspaceConnections.agentId }).from(workspaceConnections)
        .where(and(
          eq(workspaceConnections.workspaceId, workspaceId),
          eq(workspaceConnections.agentId, agent.id),
          isNotNull(workspaceConnections.blockedAt),
        ))
      if (blocked) throw new ApiError(404, 'Workspace not found')
      await checkCapacity(tx, workspaceId, { type: 'agent', id: agent.id })
      await connect(tx)
    })
  } else {
    const [usage] = await connect(db).returning({ id: workspaceConnections.agentId })
    if (!usage) throw new ApiError(404, 'Workspace not found')
  }
  return { agent: { ...agent, workspaceId }, token, grants }
}

export async function requireAgentNoteAccess(context: AgentContext, noteId: string, role: AgentRole) {
  return requireAgentNoteGrant(context.grants, noteId, role)
}

export async function requireAgentFileAccess(
  context: AgentContext,
  workspaceId: string,
  fileId: string,
  requiredRole: AgentRole,
) {
  if (context.agent.workspaceId !== workspaceId) throw new ApiError(404, 'File not found')
  const row = await db.query.files.findFirst({
    where: and(eq(files.workspaceId, workspaceId), eq(files.id, fileId), isNull(files.deletedAt)),
  })
  if (!row) {
    throw new ApiError(404, 'File not found')
  }

  const folderIds = await listFolderAncestors(workspaceId, row.parentFolderId, {})
  const role = agentGrant(context.grants, workspaceId, folderIds)?.role
  if (!role || !hasAgentRole(role, requiredRole)) {
    throw new ApiError(404, 'File not found')
  }

  return { file: row, role }
}

// Request grants are a projection. Recheck the connection and its owner's
// current folder access in the same transaction as a structural write.
export async function requireAgentEntryParentAccess(
  context: AgentContext, tx: Transaction, parentFolderId: string | null, moveFrom?: string | null,
) {
  const { id, ownerUserId, workspaceId } = context.agent
  const [active] = await tx.select({ selected: agents.selectedWorkspaces, config: workspaces.config })
    .from(agents)
    .innerJoin(agentTokens, eq(agentTokens.agentId, agents.id))
    .innerJoin(user, eq(user.id, agents.ownerUserId))
    .innerJoin(workspaceConnections, eq(workspaceConnections.agentId, agents.id))
    .innerJoin(workspaces, eq(workspaces.id, workspaceConnections.workspaceId))
    .where(and(
      eq(agents.id, id), eq(agents.ownerUserId, ownerUserId), eq(agents.access, 'edit'), isNull(agents.revokedAt),
      eq(agentTokens.id, context.token.id), isNull(agentTokens.revokedAt), gt(agentTokens.expiresAt, new Date().toISOString()),
      eq(workspaces.id, workspaceId), isNull(workspaces.suspendedAt), isNull(workspaceConnections.blockedAt),
      isNull(user.suspendedAt),
    ))
  if (!active || (active.selected && !active.selected.includes(workspaceId)) ||
    (active.config.integrations ?? 'edit') !== 'edit') throw new ApiError(404, 'Workspace not found')

  async function check(folderId: string | null, level: 'edit' | 'full_access') {
    if (!folderId) return requireWorkspaceMembership(ownerUserId, workspaceId, tx)
    const { folder } = await requireFolderAccess(ownerUserId, folderId, level, { reader: tx, excludePublic: true })
    if (folder.workspaceId !== workspaceId) throw new ApiError(404, 'Folder not found')
  }
  if (moveFrom !== undefined) await check(moveFrom, 'full_access')
  if (moveFrom !== parentFolderId) await check(parentFolderId, 'edit')
}

// A heartbeat or delivered event isn't a new API request. Refresh the
// token and grants without extending usage or charging the request limit.
export async function recheckAgentStream(context: AgentContext, noteId: string) {
  const token = await db.query.agentTokens.findFirst({
    where: and(
      eq(agentTokens.id, context.token.id), eq(agentTokens.agentId, context.agent.id),
      isNull(agentTokens.revokedAt), gt(agentTokens.expiresAt, new Date().toISOString()),
    ),
    columns: { id: true },
  })
  if (!token) throw new ApiError(401, 'Agent token expired or revoked')
  await requireAgentNoteAccessById(context.agent.id, noteId, 'view')
}

async function requireAgentNoteAccessById(agentId: string, noteId: string, role: AgentRole) {
  const agent = await db.query.agents.findFirst({
    where: and(eq(agents.id, agentId), isNull(agents.revokedAt)),
  })
  const grants = agent ? await getAgentGrants(agent) : []

  if (!agent || grants.length === 0) {
    throw new ApiError(404, 'Note not found')
  }

  return requireAgentNoteGrant(grants, noteId, role)
}

async function requireAgentNoteGrant(
  grants: AgentGrant[],
  noteId: string,
  role: AgentRole,
) {
  const note = await db.query.notes.findFirst({
    where: and(eq(notes.id, noteId), isNull(notes.deletedAt)),
  })
  if (!note) {
    throw new ApiError(404, 'Note not found')
  }

  const folderIds = await listFolderAncestors(note.workspaceId, note.parentFolderId, {})
  const grant = agentGrant(grants, note.workspaceId, folderIds, note.id)
  if (!grant || !hasAgentRole(grant.role, role)) throw new ApiError(404, 'Note not found')

  // Direct note access alone never reveals the parent folder.
  const visibleParentId = note.parentFolderId && agentGrant(grants, note.workspaceId, folderIds)
    ? note.parentFolderId : null
  return { note, grant, visibleParentId }
}

export function agentGrant(
  grants: AgentGrant[],
  workspaceId: string,
  folderIds: string[],
  noteId?: string,
) {
  let best: AgentGrant | null = null
  for (const grant of grants) {
    if (grant.workspaceId !== workspaceId) continue
    const applies = grant.scopeType === 'workspace'
      || (grant.scopeType === 'note' && grant.scopeId === noteId)
      || (grant.scopeType === 'folder' && grant.scopeId && folderIds.includes(grant.scopeId))
    if (applies && (!best || hasAgentRole(grant.role, best.role))) best = grant
  }
  return best
}

function normalizeAgentName(value: string) {
  const name = value.trim()
  if (name.length < 2 || name.length > 80) {
    throw new ApiError(400, 'Agent name must be 2-80 characters')
  }
  return name
}

async function getAgentGrants(agent: typeof agents.$inferSelect): Promise<AgentGrant[]> {
  await assertUserActive(agent.ownerUserId)
  const [memberships, shared] = await Promise.all([
    db.query.members.findMany({
      where: eq(members.userId, agent.ownerUserId),
      columns: { workspaceId: true },
    }),
    db.query.shares.findMany({
      where: and(eq(shares.granteeType, 'user'), eq(shares.granteeId, agent.ownerUserId)),
      columns: { workspaceId: true, resourceType: true, resourceId: true, accessLevel: true },
    }),
  ])
  // These grants are request-local projections of current user access, never persisted copies.
  const projected: AgentGrant[] = memberships.map(({ workspaceId }) => ({
    workspaceId, scopeType: 'workspace', scopeId: null, role: 'edit',
  }))
  for (const row of shared) {
    if (row.resourceType !== 'note' && row.resourceType !== 'folder') continue
    projected.push({
      workspaceId: row.workspaceId,
      scopeType: row.resourceType,
      scopeId: row.resourceId,
      role: normalizeAgentRole(row.accessLevel),
    })
  }
  const ids = new Set(projected.map((row) => row.workspaceId))
  const selected = agent.selectedWorkspaces
  const allowed = [...ids].filter((id) => !selected || selected.includes(id))
  if (!allowed.length) return []
  const rows = await db.query.workspaces.findMany({
    where: and(inList(workspaces.id, allowed), isNull(workspaces.suspendedAt)),
    columns: { id: true, config: true },
  })
  const policy = new Map(rows.map((row) => [row.id, row.config.integrations ?? 'edit']))
  const blocked = await db.query.workspaceConnections.findMany({
    where: and(eq(workspaceConnections.agentId, agent.id), isNotNull(workspaceConnections.blockedAt)),
    columns: { workspaceId: true },
  })
  for (const row of blocked) policy.delete(row.workspaceId)
  return projected.flatMap((row) => {
    const limit = policy.get(row.workspaceId)
    if (!limit || limit === 'disabled') return []
    const role =
      agent.access === 'view' || limit === 'view' ? 'view' : row.role === 'full_access' ? 'edit' : row.role
    return [{ ...row, role }]
  })
}

function resourceId(segment: string) {
  try {
    return decodeURIComponent(segment)
  } catch {
    throw new ApiError(400, 'Invalid resource identifier')
  }
}

async function resolveAgentWorkspace(
  request: Request,
  agent: typeof agents.$inferSelect,
  grants: AgentGrant[],
) {
  const url = new URL(request.url)
  const noteId = /^\/api\/agent\/notes\/([^/]+)/.exec(url.pathname)?.[1]
  // A resource route fixes the workspace used for grants, usage and capacity.
  // Discovery preferences only select a workspace on unscoped routes.
  const resourceWorkspace = /^\/api\/workspaces\/([^/]+)/.exec(url.pathname)?.[1]
  let workspaceId = resourceWorkspace
    ? resourceId(resourceWorkspace)
    : url.searchParams.get('workspaceId') ?? request.headers.get('X-Workspace-Id')
  if (noteId) {
    const note = await db.query.notes.findFirst({
      where: eq(notes.id, resourceId(noteId)),
      columns: { workspaceId: true },
    })
    if (!note) throw new ApiError(404, 'Note not found')
    workspaceId = note.workspaceId
  }
  if (!workspaceId) {
    const owner = await db.query.user.findFirst({
      where: eq(user.id, agent.ownerUserId),
      columns: { defaultWorkspaceId: true },
    })
    workspaceId = grants.some((g) => g.workspaceId === owner?.defaultWorkspaceId)
      ? (owner?.defaultWorkspaceId ?? null)
      : null
  }
  workspaceId ??= grants[0]?.workspaceId ?? null
  if (!workspaceId || !grants.some((grant) => grant.workspaceId === workspaceId)) {
    throw new ApiError(404, 'Workspace not found')
  }
  const workspace = await db.query.workspaces.findFirst({
    where: eq(workspaces.id, workspaceId),
    columns: { suspendedAt: true },
  })
  if (!workspace) throw new ApiError(404, 'Workspace not found')
  assertWorkspaceActive(workspace)
  return workspaceId
}

export async function listPersonalAgentsForUser(userId: string) {
  const rows = await db
    .select({ agent: agents, token: agentTokens })
    .from(agents)
    .innerJoin(agentTokens, eq(agentTokens.agentId, agents.id))
    .where(
      and(
        eq(agents.ownerUserId, userId),
        isNull(agents.revokedAt),
        isNull(agentTokens.revokedAt),
      ),
    )
  return {
    agents: rows.map(({ agent, token }) => ({
      id: agent.id,
      access: agent.access,
      selectedWorkspaces: agent.selectedWorkspaces,
      oauthClientId: agent.oauthClientId,
      name: agent.name,
      ownerUserId: agent.ownerUserId,
      createdAt: agent.createdAt,
      expiresAt: token.expiresAt===neverExpires?null:token.expiresAt,
      lastUsedAt: token.lastUsedAt,
      tokenPrefix: token.tokenPrefix,
    })),
  }
}

async function validateSelection(userId: string, selected?: string[] | null) {
  if (!selected) return
  const { listAccessibleWorkspacesForUser } = await import('@/server/workspace/view')
  const allowed = new Set((await listAccessibleWorkspacesForUser(userId)).map((row) => row.id))
  if (!selected.length || selected.some((id) => !allowed.has(id)))
    throw new ApiError(400, 'Select an accessible workspace')
}

export async function createPersonalAgentForUser(
  userId: string,
  input: {
    name: string
    expiresInDays: number|null
    access?: 'view' | 'edit'
    selectedWorkspaces?: string[] | null
    oauthClientId?: string
  },
) {
  await validateSelection(userId, input.selectedWorkspaces)
  await assertUserActive(userId)
  const name = normalizeAgentName(input.name)
  const createdAt = new Date().toISOString()
  if(!input.oauthClientId && input.expiresInDays===null) throw new ApiError(400,'API keys require an expiration')
  const expiresAt=connectionExpiration(input.expiresInDays)
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
  const id = crypto.randomUUID()
  await db.transaction(async (tx) => {
    await tx
      .insert(agents)
      .values({
        id,
        name,
        ownerUserId: userId,
        access: input.access ?? 'edit',
        selectedWorkspaces: input.selectedWorkspaces ?? null,
        oauthClientId: input.oauthClientId,
        createdAt,
        updatedAt: createdAt,
      })
    await tx
      .insert(agentTokens)
      .values({
        id: crypto.randomUUID(),
        agentId: id,
        tokenHash: hashToken(token),
        tokenPrefix: token.slice(0, 18),
        createdAt,
        expiresAt,
      })
  })
  return {
    agent: {
      id,
      name,
      access: input.access ?? 'edit',
      selectedWorkspaces: input.selectedWorkspaces ?? null,
      oauthClientId: input.oauthClientId ?? null,
      ownerUserId: userId,
      createdAt,
      expiresAt,
      lastUsedAt: null,
      tokenPrefix: token.slice(0, 18),
    },
    token,
  }
}

export async function updateConnection(
  userId: string,
  id: string,
  settings: { access: 'view' | 'edit'; selectedWorkspaces: string[] | null },
  renewal?: { clientId: string; days: number | null },
) {
  await validateSelection(userId, settings.selectedWorkspaces)
  return db.transaction(async (tx) => {
    const condition = and(
      renewal ? eq(agents.oauthClientId, renewal.clientId) : undefined,
      eq(agents.id, id),
      eq(agents.ownerUserId, userId),
      isNull(agents.revokedAt),
    )
    const [connection] = await tx.select({ id: agents.id }).from(agents).where(condition)
    if (!connection) throw new ApiError(404, 'Connection not found')
    await tx.update(agents).set({ ...settings, updatedAt: new Date().toISOString() }).where(condition)
    if (renewal)
      await tx
        .update(agentTokens)
        .set({ expiresAt: connectionExpiration(renewal.days) })
        .where(and(eq(agentTokens.agentId, id), isNull(agentTokens.revokedAt)))
    return connection
  })
}

export async function revokePersonalAgentForUser(userId: string, agentId: string) {
  const agent = await db.query.agents.findFirst({
    where: and(eq(agents.id, agentId), eq(agents.ownerUserId, userId)),
  })
  if (!agent) throw new ApiError(404, 'Agent not found')
  const revokedAt = new Date().toISOString()
  await db.transaction(async (tx) => {
    if (agent.oauthClientId) {
      for (const table of [oauthAccessToken, oauthRefreshToken, oauthConsent]) {
        await tx.delete(table).where(and(eq(table.userId, userId), eq(table.clientId, agent.oauthClientId)))
      }
    }
    await tx.update(agents).set({ revokedAt, updatedAt: revokedAt }).where(eq(agents.id, agentId))
    await tx.update(agentTokens).set({ revokedAt }).where(eq(agentTokens.agentId, agentId))
  })
  return { ok: true as const }
}

export function normalizeAgentRole(value: string): AgentRole {
  if (AGENT_ACCESS_LEVELS.some((level) => level === value)) return value as AgentRole
  throw new ApiError(400, 'Invalid agent role')
}

export function hasAgentRole(current: AgentRole, required: AgentRole) {
  return hasRequiredAccess(current, required)
}

export function bestAgentRole(roles: Array<AgentRole>) {
  return roles.reduce<AgentRole | null>((best, role) => {
    if (!best) return role
    return hasRequiredAccess(role, best) ? role : best
  }, null)
}

function normalizeExpiresInDays(value: number) {
  if (!Number.isInteger(value) || value < 1 || value > MAX_EXPIRES_IN_DAYS) {
    throw new ApiError(400, `Expiration must be 1-${MAX_EXPIRES_IN_DAYS} days`)
  }
  return value
}

function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

export function checkAgentRateLimit(tokenId: string) {
  const now = Date.now()
  if (now >= sweepAfter) {
    for (const [key, value] of rateBuckets) if (value.resetAt <= now) rateBuckets.delete(key)
    sweepAfter = now + AGENT_RATE_LIMIT_WINDOW_MS
  }
  const current = rateBuckets.get(tokenId)
  if (!current || current.resetAt <= now) {
    rateBuckets.set(tokenId, { count: 1, resetAt: now + AGENT_RATE_LIMIT_WINDOW_MS })
    return
  }

  if (current.count >= AGENT_RATE_LIMIT_MAX) {
    throw new ApiError(429, 'Rate limit exceeded', {
      'Retry-After': String(Math.ceil((current.resetAt - now) / 1000)),
    })
  }

  current.count += 1
}

export function resetAgentRateLimitsForTest() {
  rateBuckets.clear()
}
