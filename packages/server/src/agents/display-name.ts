import { sql } from 'drizzle-orm'
import { agents } from '@/db/app-schema'
import { user } from '@/db/auth-schema'

// Resolve the owner even for revoked connections retained in history.
export const connectionDisplayName = sql<string>`coalesce(
  (select nullif(trim(owner.name), '') from ${user} as owner where owner.id=${agents.ownerUserId}) || ' via ', ''
) || case when ${agents.oauthClientId} is null
  then 'API key' else ${agents.name} end`
