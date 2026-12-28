import { and, eq, exists, ne, or, sql } from 'drizzle-orm'

import { db } from '@/db'
import { account, user } from '@/db/auth-schema'
import { workspaces } from '@/db/app-schema'
import { isReservedHandle, sanitizeEntryName, sanitizeSlug } from '@/lib/workspace/names'
import { ApiError } from '@/server/api-error'

export async function getHandleCandidate(userId: string) {
  const candidate = await db.query.user.findFirst({
    where: eq(user.id, userId),
    columns: {
      name: true,
      email: true,
    },
  })
  const githubAccount = await db.query.account.findFirst({
    where: and(eq(account.userId, userId), eq(account.providerId, 'github')),
    columns: {
      accessToken: true,
    },
  })

  if (!candidate) {
    return 'user'
  }

  const githubLogin = await resolveGithubLogin(githubAccount?.accessToken ?? null)

  return sanitizeSlug(
    githubLogin || candidate.name || candidate.email.split('@')[0] || 'user',
    'user',
  )
}

export async function allocateUniqueHandle(desired: string) {
  const base = sanitizeSlug(desired, 'user')
  const workspaceRows = await db.query.workspaces.findMany({
    columns: { handle: true },
  })
  const userRows = await db.query.user.findMany({
    columns: { handle: true },
  })

  const used = new Set<string>()
  if (isReservedHandle(base)) {
    used.add(base.toLocaleLowerCase())
  }
  for (const row of workspaceRows) {
    used.add(row.handle.toLocaleLowerCase())
  }
  for (const row of userRows) {
    if (row.handle) {
      used.add(row.handle.toLocaleLowerCase())
    }
  }

  if (!used.has(base.toLocaleLowerCase())) {
    return base
  }

  let suffix = 1
  while (true) {
    const candidate = `${base}-${suffix}`
    if (!used.has(candidate.toLocaleLowerCase())) {
      return candidate
    }

    suffix += 1
  }
}

export function normalizeHandle(desired: string | null) {
  const handle = sanitizeSlug(desired ?? '', '')

  if (!handle) {
    throw new ApiError(400, 'Handle is required')
  }

  if (!/^[a-z0-9](?:[a-z0-9-]{1,37}[a-z0-9])$/.test(handle)) {
    throw new ApiError(400, 'Handle must be 3-39 chars, lowercase letters/digits, and optional dashes')
  }

  if (isReservedHandle(handle)) {
    throw new ApiError(400, 'Handle is reserved')
  }

  return handle
}

// The only shared handle belongs to an account and its personal workspace.
// Resolve conflicts in the same transaction as the assignment.
type HandleOwner = { userId: string; workspaceId?: string }

export function handleTaken(handle: string, owner?: HandleOwner) {
  return or(
    exists(db.select({ id: workspaces.id }).from(workspaces).where(and(
      eq(workspaces.handle, handle), owner?.workspaceId ? ne(workspaces.id, owner.workspaceId) : undefined,
    ))),
    exists(db.select({ id: user.id }).from(user).where(and(
      eq(user.handle, handle), owner ? ne(user.id, owner.userId) : undefined,
    ))),
  )
}

export async function requireAvailableHandle(handle: string, tx: Pick<typeof db, 'all'>, owner?: HandleOwner) {
  const [taken] = await tx.all(sql`select 1 where ${handleTaken(handle, owner)}`)
  if (taken) throw new ApiError(409, 'Handle is already taken')
}

export function defaultWorkspaceName(userName: string | null, handle: string) {
  const firstName = userName
    ? sanitizeEntryName(userName, '')
        .split(' ')
        .find(Boolean)
    : null

  const ownerName = firstName || handle
  return sanitizeEntryName(`${ownerName}'s space`, `${handle}'s space`)
}

async function resolveGithubLogin(accessToken: string | null) {
  if (!accessToken) {
    return null
  }

  try {
    const response = await fetch('https://api.github.com/user', {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${accessToken}`,
      },
    })

    if (!response.ok) {
      return null
    }

    const payload = (await response.json()) as { login?: unknown }
    return typeof payload.login === 'string' && payload.login.trim().length > 0 ? payload.login : null
  } catch {
    return null
  }
}
