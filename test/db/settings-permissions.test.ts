import { expect, it } from 'vitest'

import { db } from '@/db'
import { imports } from '@/db/app-schema'
import { listWorkspaceImportsForUser } from '@/server/imports/service'
import {
  getWorkspaceSettingsForUser,
  updateWorkspaceSettingsForUser,
} from '@/server/workspace/settings'
import {
  id,
  insertInvite,
  insertMember,
  insertUser,
  insertWorkspace,
  now,
} from './helpers'
import { describeDb, expectApiError, setupDbTests } from './permissions-helpers'

describeDb('settings permission database integration', () => {
  setupDbTests()

  it('hides member and invite management data from regular members', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const admin = await insertUser({ email: `${id('admin')}@example.com` })
    const member = await insertUser({ email: `${id('member')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('settings') })
    await insertMember(workspace.id, owner.id, 'owner')
    await insertMember(workspace.id, admin.id, 'admin')
    await insertMember(workspace.id, member.id, 'member')
    await insertInvite({
      workspaceId: workspace.id,
      resourceType: 'workspace',
      resourceId: workspace.id,
      email: `${id('invite')}@example.com`,
      accessLevel: 'member',
      invitedByUserId: owner.id,
    })

    const memberSettings = await getWorkspaceSettingsForUser(member.id, workspace.id)
    expect(memberSettings.role).toBe('member')
    expect(memberSettings.members).toEqual([])
    expect(memberSettings.invites).toEqual([])

    const adminSettings = await getWorkspaceSettingsForUser(admin.id, workspace.id)
    expect(adminSettings.role).toBe('admin')
    expect(adminSettings.members.map((row) => row.id).sort()).toEqual([
      admin.id,
      member.id,
      owner.id,
    ].sort())
    expect(adminSettings.invites).toHaveLength(1)
  })

  it('keeps workspace profile owner-only and config admin-manageable', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const admin = await insertUser({ email: `${id('admin')}@example.com` })
    const member = await insertUser({ email: `${id('member')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('settings') })
    await insertMember(workspace.id, owner.id, 'owner')
    await insertMember(workspace.id, admin.id, 'admin')
    await insertMember(workspace.id, member.id, 'member')

    await expect(updateWorkspaceSettingsForUser(admin.id, workspace.id, { name: 'Renamed' })).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 403)
      return true
    })
    await expect(updateWorkspaceSettingsForUser(member.id, workspace.id, {
      config: { links: { path: 'relative' } },
    })).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 403)
      return true
    })

    await expect(updateWorkspaceSettingsForUser(admin.id, workspace.id, {
      config: { links: { path: 'relative' } },
    })).resolves.toMatchObject({
      role: 'admin',
      workspace: {
        config: {
          links: {
            path: 'relative',
          },
        },
      },
    })
    await expect(updateWorkspaceSettingsForUser(owner.id, workspace.id, { name: 'Renamed' })).resolves.toMatchObject({
      role: 'owner',
      workspace: {
        name: 'Renamed',
      },
    })
  })

  it('isolates concurrent owner and admin changes within the same workspace', async () => {
    const owner = await insertUser()
    const admin = await insertUser()
    const { id } = await insertWorkspace(owner.id)
    await insertMember(id, owner.id, 'owner')
    await insertMember(id, admin.id, 'admin')

    await Promise.all([
      updateWorkspaceSettingsForUser(owner.id, id, { name: 'Renamed' }),
      updateWorkspaceSettingsForUser(admin.id, id, { config: { files: { path: 'assets' } } }),
      updateWorkspaceSettingsForUser(admin.id, id, { config: { files: { allowed: { images: false } } } }),
      updateWorkspaceSettingsForUser(owner.id, id, { config: { localSync: false } }),
    ])
    const { workspace } = await getWorkspaceSettingsForUser(owner.id, id)
    expect(workspace).toMatchObject({
      name: 'Renamed',
      config: { files: { allowed: { images: false }, path: 'assets' }, localSync: false },
    })
  })

  it('normalizes upload paths and rejects oversized folders or paths before saving', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('settings') })
    await insertMember(workspace.id, owner.id, 'owner')
    const save = (path: string) => updateWorkspaceSettingsForUser(owner.id, workspace.id, {
      config: { files: { path } },
    })

    await save(' cafe\u0301/images ')
    await expect(save('é'.repeat(91))).rejects.toMatchObject({ status: 400, message: 'File path contains an invalid segment' })
    await expect(save('a'.repeat(180) + '/' + 'b'.repeat(60))).rejects.toMatchObject({ status: 400, message: 'File path is too long' })
    const settings = await getWorkspaceSettingsForUser(owner.id, workspace.id)
    expect(settings.workspace.config.files?.path).toBe('café/images')
  })

  it('keeps import history admin-only', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const admin = await insertUser({ email: `${id('admin')}@example.com` })
    const member = await insertUser({ email: `${id('member')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('settings') })
    await insertMember(workspace.id, owner.id, 'owner')
    await insertMember(workspace.id, admin.id, 'admin')
    await insertMember(workspace.id, member.id, 'member')

    const importId = id('import')
    await db.insert(imports).values({
      id: importId,
      workspaceId: workspace.id,
      createdByUserId: member.id,
      jobId: null,
      source: 'markdown',
      originalFileName: 'member.zip',
      status: 'done',
      destinationFolderId: null,
      storageKey: null,
      options: { includeAttachments: true, rewriteLinks: true },
      counts: {
        attachments: 0,
        folders: 0,
        linksRewritten: 0,
        notes: 1,
        skipped: 0,
        warnings: 0,
      },
      report: {
        allocation: {
          attachments: [],
          destinationFolderId: null,
          folders: [],
          notes: [{
            id: id('note'),
            name: 'Member',
            parentId: null,
            parentSourcePath: '',
            path: 'Member',
            sourcePath: 'member.md',
          }],
        },
        warnings: [],
      },
      error: null,
      createdAt: now,
      updatedAt: now,
      finishedAt: now,
    })
    await db.insert(imports).values({
      id: id('upload'),
      workspaceId: workspace.id,
      createdByUserId: member.id,
      jobId: null,
      source: 'files',
      originalFileName: 'member.md',
      status: 'done',
      destinationFolderId: null,
      storageKey: null,
      options: { includeAttachments: true, rewriteLinks: true },
      counts: {
        attachments: 0,
        folders: 0,
        linksRewritten: 0,
        notes: 1,
        skipped: 0,
        warnings: 0,
      },
      report: { warnings: [] },
      error: null,
      createdAt: now,
      updatedAt: now,
      finishedAt: now,
    })

    await expect(listWorkspaceImportsForUser(member.id, workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 403)
      return true
    })
    await expect(listWorkspaceImportsForUser(admin.id, workspace.id)).resolves.toEqual([
      expect.objectContaining({
        id: importId,
        report: { warnings: [] },
      }),
    ])
  })
})
