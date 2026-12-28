import { expect, it } from 'vitest'
import { getProfileForUser, updateProfileForUser, updateUserConfigForUser } from '@/server/profile/service'
import { personalWorkspace } from '@/server/workspace/personal'
import { insertWorkspace, insertMember, insertUser } from './helpers'
import { describeDb, setupDbTests } from './permissions-helpers'

describeDb('profile preferences', () => {
  setupDbTests()

  it('repairs a missing default pointer while renaming the verified personal workspace', async () => {
    const owner = await insertUser({ handle: 'old-name' })
    const personal = await insertWorkspace(owner.id, { default: true, handle: owner.handle! })
    await insertMember(personal.id, owner.id, 'owner')
    await updateProfileForUser(owner.id, { handle: 'current-name' })
    expect((await personalWorkspace(owner.id))?.handle).toBe('current-name')
  })

  it('keeps each field when two different profile changes overlap', async () => {
    const { id } = await insertUser({ handle: 'original' })
    await Promise.all([
      updateProfileForUser(id, { name: 'Editor' }),
      updateProfileForUser(id, { handle: 'revised' }),
    ])
    const { handle, name } = await getProfileForUser(id)
    expect(handle).toBe('revised')
    expect(name).toBe('Editor')
  })

  it('patches nested settings without overwriting concurrent or unrelated choices', async () => {
    const { id } = await insertUser()
    const initial = {
      onboarding: { completedAt: '2026-01-06' },
      editor: { textSize: 'lg' as const, previews: { notes: false } },
      sidebar: { workspaces: { a: { showFavorites: false }, b: { showFavorites: true } } },
    }
    await updateUserConfigForUser(id, initial)
    await Promise.all([
      updateUserConfigForUser(id, { editor: { previews: { markdown: false } } }),
      updateUserConfigForUser(id, { appearance: { theme: 'dark' } }),
      updateUserConfigForUser(id, { sidebar: { workspaces: { a: { sections: { workspace: { sort: 'updated' } } } } } }),
    ])
    const { config } = await getProfileForUser(id)
    expect(config).toMatchObject(initial)
    expect(config).toMatchObject({
      editor: { previews: { markdown: false } },
      appearance: { theme: 'dark' },
      sidebar: { workspaces: { a: { sections: { workspace: { sort: 'updated' } } } } },
    })
  })
})
