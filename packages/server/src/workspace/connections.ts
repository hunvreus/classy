import { and, eq, exists, gt, isNotNull, isNull, or } from 'drizzle-orm'
import { db } from '@/db'
import { agents, agentTokens, members, shares, workspaceConnections as usage } from '@/db/app-schema'
import { user, oauthClient } from '@/db/auth-schema'
import { ApiError } from '@/server/api-error'
import { requireWorkspaceRole } from './permissions'

export function listWorkspaceConnections(userId: string, workspaceId: string) {
  return usedConnections(userId, workspaceId)
}

async function usedConnections(userId: string, workspaceId: string, agentId?: string) {
  const { workspace } = await requireWorkspaceRole(userId, workspaceId, ['admin', 'owner'])
  const rows = await db
    .select({
      id: agents.id,
      name: oauthClient.name,
      owner: user.name,
      ownerId: user.id,
      handle: user.handle,
      client: agents.oauthClientId,
      access: agents.access,
      selected: agents.selectedWorkspaces,
      member: members.userId,
      share: shares.accessLevel,
      lastUsedAt: usage.lastUsedAt,
      blockedAt: usage.blockedAt,
    })
    .from(usage)
    .innerJoin(agents, eq(usage.agentId, agents.id))
    .innerJoin(user, eq(user.id, agents.ownerUserId))
    .leftJoin(oauthClient, eq(oauthClient.clientId, agents.oauthClientId))
    .leftJoin(members, and(eq(members.workspaceId, workspaceId), eq(members.userId, user.id)))
    .leftJoin(
      shares,
      and(eq(shares.workspaceId, workspaceId), eq(shares.granteeType, 'user'), eq(shares.granteeId, user.id)),
    )
    .where(
      and(
        eq(usage.workspaceId, workspaceId),
        agentId === undefined ? undefined : eq(usage.agentId, agentId),
        isNull(agents.revokedAt),
        or(
          isNotNull(usage.blockedAt),
          and(
            isNotNull(usage.lastUsedAt),
            isNull(user.suspendedAt),
            or(isNotNull(members.userId), isNotNull(shares.granteeId)),
            exists(db.select({ id: agentTokens.id }).from(agentTokens).where(and(
              eq(agentTokens.agentId, agents.id),
              isNull(agentTokens.revokedAt),
              gt(agentTokens.expiresAt, new Date().toISOString()),
            ))),
          ),
        ),
      ),
    )
    .orderBy(user.name, agents.id)
  const policy = workspace.config.integrations ?? 'edit'
  const result = new Map<
    string,
    {
      id: string
      clientId: string | null
      ownerId: string
      name: string
      owner: string
      type: string
      access: string
      blocked: boolean
      lastUsedAt: string | null
    }
  >()
  const ranks = ['disabled', 'view', 'comment', 'edit']
  for (const row of rows) {
    if (!row.blockedAt && row.selected && !row.selected.includes(workspaceId)) continue
    const role = row.member || row.share === 'full_access' ? 'edit' : (row.share ?? 'view')
    const access =
      row.blockedAt || policy === 'disabled'
        ? 'disabled'
        : policy === 'view' || row.access === 'view'
          ? 'view'
          : role
    const previous = result.get(row.id)
    if (previous && ranks.indexOf(previous.access) >= ranks.indexOf(access)) continue
    result.set(row.id, {
      id: row.id,
      // Pre-use blocks created by older versions must remain reversible.
      clientId: row.client,
      ownerId: row.ownerId,
      name: row.client ? (row.name || 'MCP app') : 'Personal API keys',
      owner: row.ownerId === userId ? 'You' : row.owner?.trim() || (row.handle ? '@' + row.handle : 'Unnamed user'),
      type: row.client ? 'MCP' : 'API key',
      access,
      blocked: !!row.blockedAt,
      lastUsedAt: row.lastUsedAt,
    })
  }
  return [...result.values()]
}

export async function setConnectionBlock(
  userId: string,
  workspaceId: string,
  input: { id: string; blocked: boolean },
) {
  const connections = await usedConnections(userId, workspaceId, input.id)
  if (!connections.length) throw new ApiError(404, 'Connection not found')
  const set = {
    blockedAt: input.blocked ? new Date().toISOString() : null,
    blockedBy: input.blocked ? userId : null,
  }
  await db
    .update(usage)
    .set(set)
    .where(and(eq(usage.workspaceId, workspaceId), eq(usage.agentId, input.id)))
  return { ok: true }
}
