import { patchConfig } from '@/db/operations'
import { eq } from 'drizzle-orm'
import { db } from '@/db'
import { user } from '@/db/auth-schema'
import { getProfileForUser } from '@/server/profile/service'

export async function saveOnboardingForUser(userId: string) {
  const current = await getProfileForUser(userId)
  const patch = { onboarding: { completedAt: current.config.onboarding?.completedAt ?? new Date().toISOString() } }

  // Merge in the database so unrelated preference writes are preserved.
  await db.update(user).set({
    config: patchConfig(user.config, patch),
    updatedAt: new Date(),
  }).where(eq(user.id, userId))

  return { profile: await getProfileForUser(userId) }
}
