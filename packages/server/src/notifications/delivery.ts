import { and, eq, isNull } from 'drizzle-orm'

import { db } from '@/db'
import { commentMessages, commentThreads, folders, invites, members, notes, notifications, notificationSettings, shares, workspaces } from '@/db/app-schema'
import { user } from '@/db/auth-schema'
import { ApiError } from '@/server/api-error'
import { sendEmail } from '@/server/email/service'
import { buildAppUrl, sendInviteEmail } from '@/server/invites/email'
import { getInviteDestinationPath, normalizeInviteResourceType, normalizeStoredInviteAccessLevel } from '@/server/invites/service'
import { sendExportNotificationEmail } from '@/server/exports/service'
import { checkLease, leasedWrite, type JobLease } from '@/server/jobs/service'
import { deliverySchema } from '@/server/notifications/queue'
import { publishUserEvent } from '@/server/user/events'
import { stableWorkspacePath } from '@/server/workspace/address'
import { requireNotePermission } from '@/server/workspace/permissions'

const titles = {
  'workspace.invited': 'You were added to a workspace',
  'resource.shared': 'An item was shared with you',
  'comment.mention': 'You were mentioned in a comment',
  'comment.reply': 'Someone replied to a comment thread you participated in',
}

async function notify(job: JobLease, userId: string, type: keyof typeof titles, workspaceId: string, path: string, email: boolean) {
  const actionUrl = stableWorkspacePath(workspaceId, path)
  const recipient = await db.query.user.findFirst({
    where: and(eq(user.id, userId), isNull(user.suspendedAt)), columns: { email: true, emailVerified: true },
  })
  if (!recipient) return
  const setting = await db.query.notificationSettings.findFirst({
    where: and(eq(notificationSettings.userId, userId), eq(notificationSettings.type, type)),
  })
  const id = job.id
  const title = titles[type]
  if (setting?.app !== false) {
    await leasedWrite(job, async tx => {
      await tx.insert(notifications).values({
        id, userId, workspaceId, type, title, actionUrl, createdAt: job.createdAt,
      }).onConflictDoNothing()
    })
    publishUserEvent({ type: 'notifications.invalidate', userId })
  }
  if (!email || setting?.email === false || !recipient.emailVerified) return
  await checkLease(job)
  const url = buildAppUrl(actionUrl)
  await sendEmail({
    to: recipient.email, idempotencyKey: id, subject: title,
    text: title + '\n\n' + url,
    html: '<p>' + title + '</p><a href="' + url.replaceAll('&', '&amp;').replaceAll('"', '&quot;') + '">Open in Classy</a>',
  })
}

async function comment(job: JobLease, messageId: string, userId: string, mention: boolean) {
  const message = await db.query.commentMessages.findFirst({ where: eq(commentMessages.id, messageId) })
  if (!message) return
  const thread = await db.query.commentThreads.findFirst({ where: eq(commentThreads.id, message.threadId) })
  if (!thread) return
  try {
    const { workspace, note } = await requireNotePermission(userId, thread.noteId, 'view', { excludePublic: true })
    const path = `/${workspace.handle}/notes/${note.id}`
    await notify(job, userId, mention ? 'comment.mention' : 'comment.reply', workspace.id, path, true)
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return
    throw error
  }
}

async function activeResource(type: 'note' | 'folder', workspaceId: string, id: string) {
  const table = type === 'note' ? notes : folders
  const [row] = await db.select({ name: table.name }).from(table).where(and(
    eq(table.workspaceId, workspaceId), eq(table.id, id), isNull(table.deletedAt),
  )).limit(1)
  return row
}

export async function deliverNotification(job: JobLease) {
  const input = deliverySchema.parse(job.payload)
  if (input.kind === 'export') return sendExportNotificationEmail(job, input.exportId)
  if (input.kind === 'comment') return comment(job, input.messageId, input.userId, input.mention)
  if (input.kind === 'pending') {
    const invite = await db.query.invites.findFirst({
      where: eq(invites.id, input.inviteId),
    })
    if (!invite || (invite.expiresAt && Date.parse(invite.expiresAt) <= Date.now())) return
    const workspace = await db.query.workspaces.findFirst({ where: eq(workspaces.id, invite.workspaceId) })
    if (!workspace || workspace.suspendedAt) return
    const type = normalizeInviteResourceType(invite.resourceType)
    const resource = type === 'workspace' ? workspace : await activeResource(type, workspace.id, invite.resourceId)
    if (!resource) return
    const inviter = await db.query.user.findFirst({ where: eq(user.id, invite.invitedByUserId), columns: { name: true } })
    await checkLease(job)
    return sendInviteEmail({
      to: invite.email, url: buildAppUrl('/invites/' + invite.id),
      invitedByName: inviter?.name ?? 'Someone', workspaceName: workspace.name,
      kind: type === 'workspace' ? 'workspace' : 'resource',
      resourceType: type === 'workspace' ? undefined : type, resourceName: resource.name,
      accessLevel: normalizeStoredInviteAccessLevel(type, invite.accessLevel),
    }, job.id)
  }
  if (input.kind === 'member') {
    const member = await db.query.members.findFirst({
      where: and(eq(members.workspaceId, input.workspaceId), eq(members.userId, input.userId), eq(members.createdAt, input.createdAt)),
    })
    if (!member || input.userId === input.invitedByUserId) return
    const path = await getInviteDestinationPath({ workspaceId: input.workspaceId, resourceId: input.workspaceId, resourceType: 'workspace' })
    if (path) await notify(job, input.userId, 'workspace.invited', input.workspaceId, path, input.email)
    return
  }
  const share = await db.query.shares.findFirst({ where: eq(shares.id, input.shareId) })
  if (!share || share.granteeType !== 'user' || !share.granteeId || share.granteeId === share.createdByUserId) return
  const path = await getInviteDestinationPath(share)
  if (path) await notify(job, share.granteeId, 'resource.shared', share.workspaceId, path, input.email)
}
