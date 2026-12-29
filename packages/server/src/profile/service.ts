import type { RouteSession } from '@classy/contracts/navigation'
import { eq } from 'drizzle-orm'

import { db } from '@/db'
import { patchConfig } from '@/db/operations'
import { account, user } from '@/db/auth-schema'
import { workspaces } from '@/db/app-schema'
import { assertWorkspaceActive } from '@/server/admin/service'
import { normalizeHandle, requireAvailableHandle } from '@/server/workspace/handle'
import { normalizeUserConfig, type UserConfig } from '@/lib/user/config'
import { ApiError } from '@/server/api'
import { invalidateWorkspaceEntries } from '@/server/workspace/events'
import { personalWorkspace } from '@/server/workspace/personal'
import { deleteAvatarByUrl } from '@/server/avatars/service'

type Identity = {
  provider: 'Email' | 'Google' | 'GitHub'
  value: string
}

export async function getProfileForUser(userId: string) {
  const profile = await db.query.user.findFirst({
    where: eq(user.id, userId),
    columns: {
      id: true,
      name: true,
      email: true,
      handle: true,
      image: true,
      config: true,
    },
  })

  if (!profile) {
    throw new ApiError(404, 'User not found')
  }

  return profileFromUser(profile, profile.config)
}

// The uncached session join already contains these fields during startup.
export async function profileFromUser({ id, name, email, handle, image }: RouteSession['user'], config: UserConfig) {
  return {
    id, name, email, handle, image,
    config: normalizeUserConfig(config),
    identities: await getIdentities(id, email),
  }
}

export async function updateUserConfigForUser(userId: string, config: UserConfig) {
  // Apply only the requested fields. Defaults belong to reads, never to a PATCH.
  await db.update(user).set({
    config: patchConfig(user.config, config),
    updatedAt: new Date(),
  }).where(eq(user.id, userId))

  return getProfileForUser(userId)
}

export async function updateProfileForUser(userId: string, input: { name?: string; image?: string | null; handle?: string }) {
  const name = input.name?.trim()
  if (name === '') {
    throw new ApiError(400, 'Name is required')
  }

  const { removedImage, renamedWorkspace } = await db.transaction(async tx => {
    const current = await tx.query.user.findFirst({
      where: eq(user.id, userId),
      columns: {
        id: true,
        handle: true,
        image: true,
        defaultWorkspaceId: true,
      },
    })

    if (!current) {
      throw new ApiError(404, 'User not found')
    }

    const nextHandle = input.handle === undefined ? current.handle : normalizeHandle(input.handle)
    const nextImage = input.image === undefined ? current.image : input.image?.trim() || null
    const handleChanged = nextHandle !== current.handle

    const personal = handleChanged ? await personalWorkspace(userId, tx) : undefined
    if (handleChanged && nextHandle) {
      if (!personal && current.defaultWorkspaceId) {
        throw new ApiError(409, 'Personal workspace not found. Contact your administrator.')
      }
      if (personal) assertWorkspaceActive(personal)
      await requireAvailableHandle(nextHandle, tx, { userId, workspaceId: personal?.id })
    }
    await tx
      .update(user)
      .set({
        name,
        handle: handleChanged ? nextHandle : undefined,
        defaultWorkspaceId: personal?.id,
        image: input.image === undefined ? undefined : nextImage,
        updatedAt: new Date(),
      })
      .where(eq(user.id, userId))

    if (personal && nextHandle) {
      await tx
        .update(workspaces)
        .set({
          handle: nextHandle,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(workspaces.id, personal.id))
    }
    return {
      removedImage: current.image !== nextImage ? current.image : null,
      renamedWorkspace: personal?.id,
    }
  })

  if (renamedWorkspace) invalidateWorkspaceEntries(renamedWorkspace)
  if (removedImage) await deleteAvatarByUrl(removedImage)
  return getProfileForUser(userId)
}

async function getIdentities(userId: string, email: string): Promise<Array<Identity>> {
  const providerRows = await db.query.account.findMany({
    where: eq(account.userId, userId),
    columns: {
      providerId: true,
      accountId: true,
    },
  })

  const identities: Array<Identity> = [{ provider: 'Email', value: email }]
  const seen = new Set(['Email'])

  for (const row of providerRows) {
    if (row.providerId === 'google' && !seen.has('Google')) {
      identities.push({ provider: 'Google', value: email })
      seen.add('Google')
      continue
    }

    if (row.providerId === 'github' && !seen.has('GitHub')) {
      identities.push({ provider: 'GitHub', value: row.accountId })
      seen.add('GitHub')
    }
  }

  return identities
}
