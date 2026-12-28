import { sql } from 'drizzle-orm'
import { blob, check, foreignKey, index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

import type { WorkspaceConfig, NoteVersionAttributionPayload, EventData, AuditMetadata, JobPayload, ExportOptions, ImportOptions, ImportCounts, ImportReport, NotificationData } from './types'
export type * from './types'
import { user } from './auth-schema'

export const workspaces = sqliteTable(
  'workspaces',
  {
    id: text('id').primaryKey(),
    createdByUserId: text('created_by_user_id').notNull(),
    handle: text('handle').notNull(),
    name: text('name').notNull(),
    image: text('image'),
    suspendedAt: text('suspended_at'),
    suspendedByUserId: text('suspended_by_user_id'),
    suspensionReason: text('suspension_reason'),
    config: text('config', { mode: 'json' }).$type<WorkspaceConfig>().notNull().default(sql`'{}'`),
    default: integer('default', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('workspace_handle_unique').on(table.handle),
    index('workspace_creator_default_idx').on(table.createdByUserId, table.default),
  ],
)

export const members = sqliteTable(
  'members',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    role: text('role').notNull(),
    inviteId: text('invite_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('member_invite_unique').on(table.inviteId),
    uniqueIndex('member_workspace_user_unique').on(table.workspaceId, table.userId),
    index('member_user_idx').on(table.userId),
  ],
)

export const folders = sqliteTable(
  'folders',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    parentFolderId: text('parent_folder_id'),
    deletedAt: text('deleted_at'),
    deletedBy: text('deleted_by'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('folder_workspace_parent_idx').on(table.workspaceId, table.parentFolderId),
    uniqueIndex('folder_active_sibling_name_unique')
      .on(table.workspaceId, sql`case when ${table.parentFolderId} is null then '' else ${table.parentFolderId} end`, sql`lower(${table.name})`)
      .where(sql`${table.deletedAt} is null`),
    check('folder_name_max_bytes', sql`length(cast(${table.name} as blob)) <= 180`),
  ],
)

export const notes = sqliteTable(
  'notes',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    locked: integer('locked', { mode: 'boolean' }).notNull().default(false),
    parentFolderId: text('parent_folder_id'),
    content: text('content').notNull(),
    deletedAt: text('deleted_at'),
    deletedBy: text('deleted_by'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('note_workspace_parent_idx').on(table.workspaceId, table.parentFolderId),
    uniqueIndex('note_active_sibling_name_unique')
      .on(table.workspaceId, sql`case when ${table.parentFolderId} is null then '' else ${table.parentFolderId} end`, sql`lower(${table.name})`)
      .where(sql`${table.deletedAt} is null`),
    check('note_name_max_bytes', sql`length(cast(${table.name} as blob)) <= 180`),
  ],
)

export const noteOutlines = sqliteTable('note_outlines', {
  noteId: text('note_id').primaryKey().references(() => notes.id, { onDelete: 'cascade' }),
  headings: text('headings', { mode: 'json' }).$type<Array<{
    line: number; level: number; text: string; slug: string; normalized: string
  }>>().notNull(),
})

export const favorites = sqliteTable(
  'favorites',
  {
    userId: text('user_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('favorite_user_resource_unique').on(
      table.userId,
      table.resourceType,
      table.resourceId,
    ),
    index('favorite_user_workspace_idx').on(table.userId, table.workspaceId),
  ],
)

export const noteViews = sqliteTable('note_views', {
  workspaceId: text('workspace_id').notNull(),
  noteId: text('note_id').notNull().references(() => notes.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  viewedAt: text('viewed_at').notNull(),
}, table => [
  foreignKey({
    columns: [table.workspaceId, table.userId],
    foreignColumns: [members.workspaceId, members.userId],
  }).onDelete('cascade'),
  uniqueIndex('note_view_user_note').on(table.userId, table.noteId),
  index('note_view_recent').on(table.noteId, table.viewedAt),
  index('note_view_expiry').on(table.viewedAt),
])

export const visits = sqliteTable(
  'visits',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id').notNull(),
    visitedAt: text('visited_at').notNull(),
  },
  (table) => [
    uniqueIndex('visit_user_workspace_resource_unique').on(
      table.userId,
      table.workspaceId,
      table.resourceType,
      table.resourceId,
    ),
    index('visit_user_visited_idx').on(table.userId, table.visitedAt),
    index('visit_user_workspace_visited_idx').on(table.userId, table.workspaceId, table.visitedAt),
  ],
)

export const events = sqliteTable(
  'events',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    actorKind: text('actor_kind'),
    actorUserId: text('actor_user_id'),
    actorAgentId: text('actor_agent_id'),
    type: text('type').notNull(),
    resourceType: text('resource_type'),
    resourceId: text('resource_id'),
    parentResourceType: text('parent_resource_type'),
    parentResourceId: text('parent_resource_id'),
    data: text('data', { mode: 'json' }).$type<EventData>().notNull().default(sql`'{}'`),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('event_workspace_created_idx').on(table.workspaceId, table.createdAt),
    index('event_resource_idx').on(table.workspaceId, table.resourceType, table.resourceId),
    index('event_actor_user_idx').on(table.workspaceId, table.actorUserId, table.createdAt),
    index('event_actor_agent_idx').on(table.workspaceId, table.actorAgentId, table.createdAt),
    index('event_type_idx').on(table.workspaceId, table.type, table.createdAt),
  ],
)

export const auditEvents = sqliteTable(
  'audit_events',
  {
    id: text('id').primaryKey(),
    actorKind: text('actor_kind').notNull().default('user'),
    actorUserId: text('actor_user_id'),
    actorAgentId: text('actor_agent_id'),
    actorEmail: text('actor_email'),
    status: text('status').notNull().default('success'),
    source: text('source').notNull().default('web'),
    action: text('action').notNull(),
    scopeType: text('scope_type').notNull().default('platform'),
    scopeId: text('scope_id'),
    targetType: text('target_type'),
    targetId: text('target_id'),
    targetDisplay: text('target_display'),
    reason: text('reason'),
    metadata: text('metadata', { mode: 'json' }).$type<AuditMetadata>().notNull().default(sql`'{}'`),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    requestId: text('request_id'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    index('audit_event_created_idx').on(table.createdAt),
    index('audit_event_actor_created_idx').on(table.actorUserId, table.createdAt),
    index('audit_event_scope_idx').on(table.scopeType, table.scopeId, table.createdAt),
    index('audit_event_target_idx').on(table.targetType, table.targetId, table.createdAt),
    index('audit_event_action_idx').on(table.action, table.createdAt),
    index('audit_event_source_idx').on(table.source, table.createdAt),
  ],
)

export const jobs = sqliteTable(
  'jobs',
  {
    id: text('id').primaryKey(),
    queue: text('queue').notNull(),
    type: text('type').notNull(),
    status: text('status').notNull(),
    payload: text('payload', { mode: 'json' }).$type<JobPayload>().notNull().default(sql`'{}'`),
    priority: integer('priority').notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    runAt: text('run_at').notNull(),
    lockedBy: text('locked_by'),
    lockedUntil: text('locked_until'),
    lastError: text('last_error'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    finishedAt: text('finished_at'),
  },
  (table) => [
    index('job_claim_idx')
      .on(table.queue, table.priority, table.runAt)
      .where(sql`${table.status} = 'queued'`),
    index('job_running_lock_idx')
      .on(table.lockedUntil)
      .where(sql`${table.status} = 'running'`),
    index('job_type_status_idx').on(table.type, table.status),
  ],
)

export const exportArtifacts = sqliteTable(
  'exports',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    createdByUserId: text('created_by_user_id').notNull(),
    jobId: text('job_id').references(() => jobs.id, { onDelete: 'set null' }),
    scope: text('scope').notNull(),
    resourceType: text('resource_type'),
    resourceId: text('resource_id'),
    name: text('name').notNull(),
    format: text('format').notNull(),
    status: text('status').notNull(),
    options: text('options', { mode: 'json' }).$type<ExportOptions>().notNull().default(sql`'{}'`),
    storageKey: text('storage_key'),
    size: integer('size'),
    error: text('error'),
    expiresAt: text('expires_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    finishedAt: text('finished_at'),
  },
  (table) => [
    index('export_workspace_created_idx').on(table.workspaceId, table.createdAt),
    index('export_creator_created_idx').on(table.createdByUserId, table.createdAt),
    index('export_status_expires_idx').on(table.status, table.expiresAt),
    index('export_job_idx').on(table.jobId),
  ],
)

export const imports = sqliteTable(
  'imports',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    createdByUserId: text('created_by_user_id').notNull(),
    jobId: text('job_id').references(() => jobs.id, { onDelete: 'set null' }),
    source: text('source').notNull(),
    originalFileName: text('original_file_name').notNull(),
    status: text('status').notNull(),
    destinationFolderId: text('destination_folder_id').references(() => folders.id, { onDelete: 'set null' }),
    storageKey: text('storage_key'),
    options: text('options', { mode: 'json' }).$type<ImportOptions>().notNull().default(sql`'{}'`),
    counts: text('counts', { mode: 'json' }).$type<ImportCounts>().notNull().default(sql`'{}'`),
    report: text('report', { mode: 'json' }).$type<ImportReport>().notNull().default(sql`'{}'`),
    error: text('error'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    finishedAt: text('finished_at'),
  },
  (table) => [
    index('import_workspace_created_idx').on(table.workspaceId, table.createdAt),
    index('import_creator_created_idx').on(table.createdByUserId, table.createdAt),
    index('import_status_idx').on(table.status),
    index('import_job_idx').on(table.jobId),
  ],
)

export const notifications = sqliteTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    title: text('title').notNull(),
    body: text('body'),
    actionUrl: text('action_url'),
    resourceType: text('resource_type'),
    resourceId: text('resource_id'),
    data: text('data', { mode: 'json' }).$type<NotificationData>().notNull().default(sql`'{}'`),
    readAt: text('read_at'),
    archivedAt: text('archived_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('notification_user_created_idx').on(table.userId, table.createdAt),
    index('notification_user_unread_idx')
      .on(table.userId, table.createdAt)
      .where(sql`${table.readAt} is null and ${table.archivedAt} is null`),
    index('notification_workspace_idx').on(table.workspaceId),
  ],
)

export const notificationSettings = sqliteTable(
  'notification_settings',
  {
    userId: text('user_id').notNull(),
    type: text('type').notNull(),
    app: integer('app', { mode: 'boolean' }).notNull().default(true),
    email: integer('email', { mode: 'boolean' }).notNull().default(true),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('notification_setting_user_type_unique').on(table.userId, table.type),
  ],
)

export const noteStates = sqliteTable(
  'note_states',
  {
    noteId: text('note_id')
      .primaryKey()
      .references(() => notes.id, { onDelete: 'cascade' }),
    ydoc: blob('ydoc', { mode: 'buffer' }).notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('note_state_updated_idx').on(table.updatedAt),
  ],
)

export const noteVersions = sqliteTable(
  'note_versions',
  {
    id: text('id').primaryKey(),
    noteId: text('note_id')
      .notNull()
      .references(() => notes.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    name: text('name').notNull(),
    content: text('content').notNull(),
    state: text('state').notNull(),
    trigger: text('trigger').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('note_version_note_number_idx').on(table.noteId, table.number),
    uniqueIndex('note_version_note_number_unique').on(table.noteId, table.number),
  ],
)

export const noteVersionActors = sqliteTable(
  'note_version_actors',
  {
    versionId: text('version_id')
      .notNull()
      .references(() => noteVersions.id, { onDelete: 'cascade' }),
    actorKind: text('actor_kind').notNull().default('user'),
    userId: text('user_id'),
    agentId: text('agent_id'),
    firstSeenAt: text('first_seen_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
  },
  (table) => [
    uniqueIndex('note_version_user_actor_unique')
      .on(table.versionId, table.userId)
      .where(sql`${table.userId} is not null`),
    uniqueIndex('note_version_agent_actor_unique')
      .on(table.versionId, table.agentId)
      .where(sql`${table.agentId} is not null`),
    index('note_version_actor_version_idx').on(table.versionId),
    index('note_version_actor_user_idx').on(table.userId),
    index('note_version_actor_agent_idx').on(table.agentId),
  ],
)

export const noteVersionAttributions = sqliteTable(
  'note_version_attributions',
  {
    versionId: text('version_id')
      .primaryKey()
      .references(() => noteVersions.id, { onDelete: 'cascade' }),
    payload: text('payload', { mode: 'json' }).$type<NoteVersionAttributionPayload>().notNull(),
    createdAt: text('created_at').notNull(),
  },
)

export const noteEditBuffers = sqliteTable(
  'note_edit_buffers',
  {
    id: text('id').primaryKey(),
    noteId: text('note_id')
      .notNull()
      .references(() => notes.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    actorKind: text('actor_kind').notNull(),
    userId: text('user_id'),
    agentId: text('agent_id'),
    sequence: integer('sequence').notNull(),
    fromPos: integer('from_pos').notNull(),
    toPos: integer('to_pos').notNull(),
    oldText: text('old_text').notNull(),
    newText: text('new_text').notNull(),
    truncated: integer('truncated', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('note_edit_buffer_note_created_idx').on(table.noteId, table.createdAt),
    index('note_edit_buffer_workspace_created_idx').on(table.workspaceId, table.createdAt),
  ],
)

export const files = sqliteTable(
  'files',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    parentFolderId: text('parent_folder_id').references(() => folders.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    path: text('path').notNull(),
    kind: text('kind').notNull(),
    mimeType: text('mime_type').notNull(),
    size: integer('size').notNull(),
    storageKey: text('storage_key').notNull(),
    state: text('state').notNull(),
    createdByUserId: text('created_by_user_id'),
    createdByAgentId: text('created_by_agent_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (table) => [
    uniqueIndex('file_active_storage_key_unique')
      .on(table.storageKey)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex('file_active_folder_name_unique')
      .on(table.workspaceId, sql`case when ${table.parentFolderId} is null then '' else ${table.parentFolderId} end`, sql`lower(${table.name})`)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex('file_active_path_unique')
      .on(table.workspaceId, sql`lower(${table.path})`)
      .where(sql`${table.deletedAt} is null`),
    index('file_workspace_parent_idx').on(table.workspaceId, table.parentFolderId),
    check('file_name_max_bytes', sql`length(cast(${table.name} as blob)) <= 180`),
  ],
)

export const refs = sqliteTable(
  'refs',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    sourceNoteId: text('source_note_id')
      .notNull()
      .references(() => notes.id, { onDelete: 'cascade' }),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    rawHref: text('raw_href').notNull(),
    resolvedPath: text('resolved_path'),
    kind: text('kind').notNull(),
    anchorStart: integer('anchor_start').notNull(),
    anchorEnd: integer('anchor_end').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('ref_source_note_idx').on(table.sourceNoteId),
    index('ref_target_idx').on(table.workspaceId, table.targetType, table.targetId),
    index('ref_workspace_kind_idx').on(table.workspaceId, table.kind),
  ],
)

export const commentThreads = sqliteTable(
  'comment_threads',
  {
    id: text('id').primaryKey(),
    noteId: text('note_id')
      .notNull()
      .references(() => notes.id, { onDelete: 'cascade' }),
    anchorStart: text('anchor_start').notNull(),
    anchorEnd: text('anchor_end').notNull(),
    createdText: text('created_text').notNull(),
    createdByUserId: text('created_by_user_id'),
    createdByAgentId: text('created_by_agent_id'),
    resolvedAt: text('resolved_at'),
    resolvedByUserId: text('resolved_by_user_id'),
    resolvedByAgentId: text('resolved_by_agent_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('comment_thread_note_idx').on(table.noteId, table.createdAt),
  ],
)

export const commentMessages = sqliteTable(
  'comment_messages',
  {
    id: text('id').primaryKey(),
    threadId: text('thread_id')
      .notNull()
      .references(() => commentThreads.id, { onDelete: 'cascade' }),
    userId: text('user_id'),
    agentId: text('agent_id'),
    body: text('body').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('comment_message_thread_idx').on(table.threadId, table.createdAt),
  ],
)

export const agents = sqliteTable(
  'agents',
  {
    id: text('id').primaryKey(),
    access: text('access', { enum: ['view', 'edit'] }).notNull().default('edit'),
    selectedWorkspaces: text('selected_workspaces', { mode: 'json' }).$type<string[]>(),
    oauthClientId: text('oauth_client_id'),
    ownerUserId: text('owner_user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    revokedAt: text('revoked_at'),
  },
  (table) => [
    index('agent_owner_idx').on(table.ownerUserId),
  ],
)

export const agentTokens = sqliteTable(
  'agent_tokens',
  {
    id: text('id').primaryKey(),
    agentId: text('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    tokenPrefix: text('token_prefix').notNull(),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    lastUsedAt: text('last_used_at'),
    revokedAt: text('revoked_at'),
  },
  (table) => [
    uniqueIndex('agent_token_hash_unique').on(table.tokenHash),
    index('agent_token_agent_idx').on(table.agentId),
  ],
)

export const workspaceConnections = sqliteTable('workspace_connections', {
  workspaceId: text('workspace_id').notNull().references(()=>workspaces.id,{onDelete:'cascade'}),
  agentId: text('agent_id').notNull().references(()=>agents.id,{onDelete:'cascade'}),
  lastUsedAt: text('last_used_at'),
  blockedAt: text('blocked_at'),
  blockedBy: text('blocked_by'),
},table=>[uniqueIndex('workspace_connection_unique').on(table.workspaceId,table.agentId)])

export const shares = sqliteTable(
  'shares',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id').notNull(),
    granteeType: text('grantee_type').notNull(),
    granteeId: text('grantee_id').notNull(),
    accessLevel: text('access_level').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    inviteId: text('invite_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('share_invite_unique').on(table.inviteId),
    uniqueIndex('share_resource_grantee_unique').on(
      table.workspaceId,
      table.resourceType,
      table.resourceId,
      table.granteeType,
      table.granteeId,
    ),
    index('share_workspace_resource_idx').on(
      table.workspaceId,
      table.resourceType,
      table.resourceId,
    ),
    index('share_workspace_grantee_idx').on(table.workspaceId, table.granteeType, table.granteeId),
  ],
)

export const invites = sqliteTable(
  'invites',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id').notNull(),
    email: text('email').notNull(),
    accessLevel: text('access_level').notNull(),
    invitedByUserId: text('invited_by_user_id').notNull(),
    expiresAt: text('expires_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('invite_workspace_resource_email_unique').on(
      table.workspaceId,
      table.resourceType,
      table.resourceId,
      table.email,
    ),
    index('invite_workspace_resource_idx').on(table.workspaceId, table.resourceType, table.resourceId),
    index('invite_workspace_email_idx').on(table.workspaceId, table.email),
  ],
)

// Workers use this index for workspace-wide socket invalidation.
export const connectedDocuments = sqliteTable('connected_documents', {
  noteId: text('note_id').primaryKey().references(() => notes.id, { onDelete: 'cascade' }),
  workspaceId: text('workspace_id').notNull(),
}, table => [index('connected_workspace_idx').on(table.workspaceId)])

export const driveFolderHeads = sqliteTable('drive_folder_heads', {
  folderId: text('folder_id').primaryKey().references(() => folders.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  structure: integer('structure').notNull().default(0),
})
