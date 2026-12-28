import { afterAll, beforeAll, describe, expect, vi } from 'vitest'

import { createPersonalAgentForUser, type AgentRole } from '@/server/agents/service'
import type { ResourceType } from '@/server/workspace/permissions'
import { id, insertUser, now } from './helpers'
import { shares } from '@/db/app-schema'
import { db, closeDatabase } from '@/db'
import { ApiError } from '@/server/api-error'

const runDbTests = process.env.RUN_DB_TESTS === '1'

export const describeDb = runDbTests ? describe : describe.skip

export function setupDbTests() {
  beforeAll(() => {
    const database = new URL(process.env.DATABASE_URL ?? '').pathname.slice(1)
    if (!database.endsWith('_test')) {
      throw new Error(`Refusing to run DB tests against non-test database "${database}"`)
    }
  })

  afterAll(async () => {
    await closeDatabase()
  })
}

export function beforeWorkspaceWrite(change: () => Promise<unknown>) {
  const original = db.transaction.bind(db)
  vi.spyOn(db, 'transaction').mockImplementationOnce(async callback => {
    await change()
    return original(callback)
  })
}

export function expectApiError(error: unknown, status: number) {
  expect(error).toBeInstanceOf(ApiError)
  expect((error as ApiError).status).toBe(status)
}

// A non-member gets exactly the permissions of the resource shared with them.
export async function createGuestKey(
  creatorId: string,
  workspaceId: string,
  input: { name: string; scopeType: ResourceType; scopeId: string; role: AgentRole },
) {
  const guest = await insertUser()
  const shareId = id('share')
  await db.insert(shares).values({
    id: shareId, workspaceId, resourceType: input.scopeType, resourceId: input.scopeId,
    granteeType: 'user', granteeId: guest.id, accessLevel: input.role,
    createdByUserId: creatorId, createdAt: now, updatedAt: now,
  })
  const key = await createPersonalAgentForUser(guest.id, { name: input.name, expiresInDays: 7 })
  return { ...key, guest, shareId }
}
