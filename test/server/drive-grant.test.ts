import { createClient } from '@libsql/client/sqlite3'
import { drizzle } from 'drizzle-orm/libsql'
import { expect, it, vi } from 'vitest'
import * as app from '@/db/app-schema'
import * as auth from '@/db/auth-schema'
import { requireTreeGrant } from '@/server/drive/tree'

vi.mock('@/db', () => ({}))
vi.mock('@/server/api', () => import('@/server/api-error'))
vi.mock('@/server/workspace/permissions', () => ({}))

it('rechecks account suspension at publication even with an active workspace and token', async () => {
  const client = createClient({ url: 'file::memory:' })
  const db = drizzle(client, { schema: { ...auth, ...app } })
  try {
    await client.executeMultiple(`
      create table user (id text, suspended_at integer);
      create table api_tokens (id text, user_id text, scopes text, revoked_at integer);
      create table members (workspace_id text, user_id text, role text, created_at text, updated_at text);
      create table workspaces (id text, config text, suspended_at text);
      insert into user values ('u', null);
      insert into api_tokens values ('device', 'u', 'tree:w:', null);
      insert into members values ('w', 'u', 'owner', '', '');
      insert into workspaces values ('w', '{}', null);
    `)
    const device = { id: 'device', userId: 'u', scopes: 'tree:w:' }
    const publish = () => db.transaction(tx => requireTreeGrant(tx, device, null))
    await expect(publish()).resolves.toEqual({})
    await client.execute("update user set suspended_at = 1 where id = 'u'")
    await expect(publish()).rejects.toMatchObject({ status: 403 })
  } finally {
    client.close()
  }
})
