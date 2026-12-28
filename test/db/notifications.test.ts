import { expect, it } from 'vitest'

import { db } from '@/db'
import { notifications, workspaces } from '@/db/app-schema'
import {
  applyNotificationActionForUser, listNotificationsForUser, listNotificationSettingsForUser,
} from '@/server/notifications/service'
import { eq } from 'drizzle-orm'
import { resolveWorkspaceHandleForUser } from '@/server/workspace/view'
import { id, insertMember, insertUser, insertWorkspace, now } from './helpers'
import { describeDb, setupDbTests } from './permissions-helpers'

describeDb('notifications', () => {
  setupDbTests()

  it('preserves concurrent changes to different channels', async () => {
    const person = await insertUser()
    const type = 'comment.reply'
    await Promise.all([
      applyNotificationActionForUser(person.id, { action: 'setting', type, app: false }),
      applyNotificationActionForUser(person.id, { action: 'setting', type, email: false }),
    ])
    const settings = await listNotificationSettingsForUser(person.id)
    expect(settings.find(row => row.type === type)).toMatchObject({ app: false, email: false })
  })

  it('follows the original workspace after a handle change, including in an existing inbox', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const messages = [
      { type: 'workspace.invited', path: '' },
      { type: 'comment.reply', path: '/notes/abc' },
      { type: 'resource.shared', path: '/folders/xyz' },
    ]
    await db.insert(notifications).values(messages.map(({ type, path }) => ({
      id: id('notification'), userId: owner.id, workspaceId: workspace.id, createdAt: now, type,
      title: 'Details', actionUrl: '/' + workspace.handle + path,
    })))
    const handle = id('renamed')
    await db.update(workspaces).set({ handle }).where(eq(workspaces.id, workspace.id))
    const other = await insertWorkspace(owner.id, { handle: workspace.handle })
    await insertMember(other.id, owner.id, 'owner')
    const inbox = await listNotificationsForUser(owner.id)
    for (const { type, path } of messages) {
      const link = inbox.find(item => item.type === type)?.actionUrl ?? ''
      const address = link.split('/')[1]
      expect(link).toBe('/' + address + path)
      await expect(resolveWorkspaceHandleForUser(owner.id, address)).resolves.toMatchObject({ id: workspace.id, handle })
    }
  })

  it('limits the inbox timer to notifications that were shown to that user', async () => {
    const person = await insertUser()
    const other = await insertUser()
    const [seen, arriving, theirs] = [person, person, other].map(user => ({
      id: id('notification'), userId: user.id, type: 'comment.reply', title: 'Comment', createdAt: now,
    }))
    await db.insert(notifications).values([seen, arriving, theirs])
    await applyNotificationActionForUser(person.id, { action: 'readMany', notificationIds: [seen.id, theirs.id] })
    const inbox = await listNotificationsForUser(person.id)
    expect(inbox.find(row => row.id === seen.id)?.readAt).toBeTruthy()
    expect(inbox.find(row => row.id === arriving.id)?.readAt).toBeNull()
    expect((await listNotificationsForUser(other.id))[0].readAt).toBeNull()
    await applyNotificationActionForUser(person.id, { action: 'readAll' })
    expect((await listNotificationsForUser(person.id)).every(row => row.readAt)).toBe(true)
  })
})
