import { and, desc, eq, gt, gte, isNull, lt, ne, sql } from 'drizzle-orm'
import { db } from '@/db'
import { noteViews } from '@/db/app-schema'
import { user } from '@/db/auth-schema'
import { run, type Transaction } from '@/db/operations'
import { ApiError } from '@/server/api-error'

const FIVE_MINUTES = 300_000
const cutoff = () => new Date(Date.now() - 90 * 86_400_000).toISOString()

export async function readViewPreference(userId: string) {
  const account = await db.query.user.findFirst({
    where: eq(user.id, userId),
    columns: { shareViewsSince: true },
  })
  if (!account) throw new ApiError(404, 'Account not found')
  return { enabled: account.shareViewsSince !== null }
}

export async function setViewPreference(userId: string, enabled: boolean) {
  await db.transaction(async tx => {
    await tx.update(user).set({
      shareViewsSince: enabled ? sql`coalesce(${user.shareViewsSince}, ${new Date().toISOString()})` : null,
    }).where(eq(user.id, userId))
    if (!enabled) await tx.delete(noteViews).where(eq(noteViews.userId, userId))
  })
  return { enabled }
}

// One conditional upsert. Never derive shared activity from private Recents.
export async function recordMemberView(
  userId: string, workspaceId: string, noteId: string, now: string, writer: Transaction | typeof db = db,
) {
  const threshold = new Date(Date.parse(now) - FIVE_MINUTES).toISOString()
  await run(writer, sql`
    insert into note_views (workspace_id, note_id, user_id, viewed_at)
    select m.workspace_id, n.id, m.user_id, ${now}
    from members m
    inner join "user" u on u.id = m.user_id
    inner join notes n on n.workspace_id = m.workspace_id
    where m.workspace_id = ${workspaceId} and m.user_id = ${userId}
      and n.id = ${noteId} and n.deleted_at is null
      and u.share_views_since <= ${now} and u.suspended_at is null
    on conflict (user_id, note_id) do update set viewed_at = excluded.viewed_at
    where note_views.viewed_at <= ${threshold}
       or note_views.viewed_at < (select share_views_since from "user" where id = excluded.user_id)
  `)
}

// The membership FK removes departed viewers. A new opt-in starts a new
// visibility window even if an in-flight visit raced with the previous opt-out.
export function recentMemberViews(workspaceId: string, noteId: string, requesterId: string) {
  return db.select({
    id: user.id, name: user.name, image: user.image, viewedAt: noteViews.viewedAt,
  }).from(noteViews)
    .innerJoin(user, eq(user.id, noteViews.userId))
    .where(and(
      eq(noteViews.workspaceId, workspaceId),
      eq(noteViews.noteId, noteId),
      ne(noteViews.userId, requesterId),
      isNull(user.suspendedAt),
      gte(noteViews.viewedAt, user.shareViewsSince),
      gt(noteViews.viewedAt, cutoff()),
    ))
    .orderBy(desc(noteViews.viewedAt), noteViews.userId)
    .limit(20)
}

export function cleanupNoteViews() {
  return db.delete(noteViews).where(lt(noteViews.viewedAt, cutoff()))
}
