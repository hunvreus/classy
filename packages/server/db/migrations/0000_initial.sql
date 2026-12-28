CREATE TABLE `agent_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`token_prefix` text NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`last_used_at` text,
	`revoked_at` text,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_token_hash_unique` ON `agent_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `agent_token_agent_idx` ON `agent_tokens` (`agent_id`);--> statement-breakpoint
CREATE TABLE `agents` (
	`id` text PRIMARY KEY NOT NULL,
	`access` text DEFAULT 'edit' NOT NULL,
	`selected_workspaces` text,
	`oauth_client_id` text,
	`owner_user_id` text NOT NULL,
	`name` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`revoked_at` text,
	FOREIGN KEY (`owner_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_owner_idx` ON `agents` (`owner_user_id`);--> statement-breakpoint
CREATE TABLE `audit_events` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_kind` text DEFAULT 'user' NOT NULL,
	`actor_user_id` text,
	`actor_agent_id` text,
	`actor_email` text,
	`status` text DEFAULT 'success' NOT NULL,
	`source` text DEFAULT 'web' NOT NULL,
	`action` text NOT NULL,
	`scope_type` text DEFAULT 'platform' NOT NULL,
	`scope_id` text,
	`target_type` text,
	`target_id` text,
	`target_display` text,
	`reason` text,
	`metadata` text DEFAULT '{}' NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`request_id` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `audit_event_created_idx` ON `audit_events` (`created_at`);--> statement-breakpoint
CREATE INDEX `audit_event_actor_created_idx` ON `audit_events` (`actor_user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_event_scope_idx` ON `audit_events` (`scope_type`,`scope_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_event_target_idx` ON `audit_events` (`target_type`,`target_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_event_action_idx` ON `audit_events` (`action`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_event_source_idx` ON `audit_events` (`source`,`created_at`);--> statement-breakpoint
CREATE TABLE `comment_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`user_id` text,
	`agent_id` text,
	`body` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `comment_threads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `comment_message_thread_idx` ON `comment_messages` (`thread_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `comment_threads` (
	`id` text PRIMARY KEY NOT NULL,
	`note_id` text NOT NULL,
	`anchor_start` text NOT NULL,
	`anchor_end` text NOT NULL,
	`created_text` text NOT NULL,
	`created_by_user_id` text,
	`created_by_agent_id` text,
	`resolved_at` text,
	`resolved_by_user_id` text,
	`resolved_by_agent_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`note_id`) REFERENCES `notes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `comment_thread_note_idx` ON `comment_threads` (`note_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `connected_documents` (
	`note_id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	FOREIGN KEY (`note_id`) REFERENCES `notes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `connected_workspace_idx` ON `connected_documents` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `drive_folder_heads` (
	`folder_id` text PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`structure` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`folder_id`) REFERENCES `folders`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `events` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`actor_kind` text,
	`actor_user_id` text,
	`actor_agent_id` text,
	`type` text NOT NULL,
	`resource_type` text,
	`resource_id` text,
	`parent_resource_type` text,
	`parent_resource_id` text,
	`data` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `event_workspace_created_idx` ON `events` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `event_resource_idx` ON `events` (`workspace_id`,`resource_type`,`resource_id`);--> statement-breakpoint
CREATE INDEX `event_actor_user_idx` ON `events` (`workspace_id`,`actor_user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `event_actor_agent_idx` ON `events` (`workspace_id`,`actor_agent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `event_type_idx` ON `events` (`workspace_id`,`type`,`created_at`);--> statement-breakpoint
CREATE TABLE `exports` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`created_by_user_id` text NOT NULL,
	`job_id` text,
	`scope` text NOT NULL,
	`resource_type` text,
	`resource_id` text,
	`name` text NOT NULL,
	`format` text NOT NULL,
	`status` text NOT NULL,
	`options` text DEFAULT '{}' NOT NULL,
	`storage_key` text,
	`size` integer,
	`error` text,
	`expires_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`finished_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `export_workspace_created_idx` ON `exports` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `export_creator_created_idx` ON `exports` (`created_by_user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `export_status_expires_idx` ON `exports` (`status`,`expires_at`);--> statement-breakpoint
CREATE INDEX `export_job_idx` ON `exports` (`job_id`);--> statement-breakpoint
CREATE TABLE `favorites` (
	`user_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`resource_type` text NOT NULL,
	`resource_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `favorite_user_resource_unique` ON `favorites` (`user_id`,`resource_type`,`resource_id`);--> statement-breakpoint
CREATE INDEX `favorite_user_workspace_idx` ON `favorites` (`user_id`,`workspace_id`);--> statement-breakpoint
CREATE TABLE `files` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`parent_folder_id` text,
	`name` text NOT NULL,
	`path` text NOT NULL,
	`kind` text NOT NULL,
	`mime_type` text NOT NULL,
	`size` integer NOT NULL,
	`storage_key` text NOT NULL,
	`state` text NOT NULL,
	`created_by_user_id` text,
	`created_by_agent_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_folder_id`) REFERENCES `folders`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "file_name_max_bytes" CHECK(length(cast("files"."name" as blob)) <= 180)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `file_active_storage_key_unique` ON `files` (`storage_key`) WHERE "files"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `file_active_folder_name_unique` ON `files` (`workspace_id`,case when "parent_folder_id" is null then '' else "parent_folder_id" end,lower("name")) WHERE "files"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `file_active_path_unique` ON `files` (`workspace_id`,lower("path")) WHERE "files"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `file_workspace_parent_idx` ON `files` (`workspace_id`,`parent_folder_id`);--> statement-breakpoint
CREATE TABLE `folders` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`parent_folder_id` text,
	`deleted_at` text,
	`deleted_by` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "folder_name_max_bytes" CHECK(length(cast("folders"."name" as blob)) <= 180)
);
--> statement-breakpoint
CREATE INDEX `folder_workspace_parent_idx` ON `folders` (`workspace_id`,`parent_folder_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `folder_active_sibling_name_unique` ON `folders` (`workspace_id`,case when "parent_folder_id" is null then '' else "parent_folder_id" end,lower("name")) WHERE "folders"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `imports` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`created_by_user_id` text NOT NULL,
	`job_id` text,
	`source` text NOT NULL,
	`original_file_name` text NOT NULL,
	`status` text NOT NULL,
	`destination_folder_id` text,
	`storage_key` text,
	`options` text DEFAULT '{}' NOT NULL,
	`counts` text DEFAULT '{}' NOT NULL,
	`report` text DEFAULT '{}' NOT NULL,
	`error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`finished_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`destination_folder_id`) REFERENCES `folders`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `import_workspace_created_idx` ON `imports` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `import_creator_created_idx` ON `imports` (`created_by_user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `import_status_idx` ON `imports` (`status`);--> statement-breakpoint
CREATE INDEX `import_job_idx` ON `imports` (`job_id`);--> statement-breakpoint
CREATE TABLE `invites` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`resource_type` text NOT NULL,
	`resource_id` text NOT NULL,
	`email` text NOT NULL,
	`access_level` text NOT NULL,
	`invited_by_user_id` text NOT NULL,
	`expires_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invite_workspace_resource_email_unique` ON `invites` (`workspace_id`,`resource_type`,`resource_id`,`email`);--> statement-breakpoint
CREATE INDEX `invite_workspace_resource_idx` ON `invites` (`workspace_id`,`resource_type`,`resource_id`);--> statement-breakpoint
CREATE INDEX `invite_workspace_email_idx` ON `invites` (`workspace_id`,`email`);--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`queue` text NOT NULL,
	`type` text NOT NULL,
	`status` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 3 NOT NULL,
	`run_at` text NOT NULL,
	`locked_by` text,
	`locked_until` text,
	`last_error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`finished_at` text
);
--> statement-breakpoint
CREATE INDEX `job_claim_idx` ON `jobs` (`queue`,`priority`,`run_at`) WHERE "jobs"."status" = 'queued';--> statement-breakpoint
CREATE INDEX `job_running_lock_idx` ON `jobs` (`locked_until`) WHERE "jobs"."status" = 'running';--> statement-breakpoint
CREATE INDEX `job_type_status_idx` ON `jobs` (`type`,`status`);--> statement-breakpoint
CREATE TABLE `members` (
	`workspace_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`invite_id` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `member_workspace_user_unique` ON `members` (`workspace_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `member_user_idx` ON `members` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `member_invite_unique` ON `members` (`invite_id`);--> statement-breakpoint
CREATE TABLE `note_edit_buffers` (
	`id` text PRIMARY KEY NOT NULL,
	`note_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`actor_kind` text NOT NULL,
	`user_id` text,
	`agent_id` text,
	`sequence` integer NOT NULL,
	`from_pos` integer NOT NULL,
	`to_pos` integer NOT NULL,
	`old_text` text NOT NULL,
	`new_text` text NOT NULL,
	`truncated` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`note_id`) REFERENCES `notes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `note_edit_buffer_note_created_idx` ON `note_edit_buffers` (`note_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `note_edit_buffer_workspace_created_idx` ON `note_edit_buffers` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `note_states` (
	`note_id` text PRIMARY KEY NOT NULL,
	`ydoc` blob NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`note_id`) REFERENCES `notes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `note_state_updated_idx` ON `note_states` (`updated_at`);--> statement-breakpoint
CREATE TABLE `note_outlines` (
	`note_id` text PRIMARY KEY NOT NULL,
	`headings` text NOT NULL,
	FOREIGN KEY (`note_id`) REFERENCES `notes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `note_version_actors` (
	`version_id` text NOT NULL,
	`actor_kind` text DEFAULT 'user' NOT NULL,
	`user_id` text,
	`agent_id` text,
	`first_seen_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	FOREIGN KEY (`version_id`) REFERENCES `note_versions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `note_version_user_actor_unique` ON `note_version_actors` (`version_id`,`user_id`) WHERE "note_version_actors"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `note_version_agent_actor_unique` ON `note_version_actors` (`version_id`,`agent_id`) WHERE "note_version_actors"."agent_id" is not null;--> statement-breakpoint
CREATE INDEX `note_version_actor_version_idx` ON `note_version_actors` (`version_id`);--> statement-breakpoint
CREATE INDEX `note_version_actor_user_idx` ON `note_version_actors` (`user_id`);--> statement-breakpoint
CREATE INDEX `note_version_actor_agent_idx` ON `note_version_actors` (`agent_id`);--> statement-breakpoint
CREATE TABLE `note_version_attributions` (
	`version_id` text PRIMARY KEY NOT NULL,
	`payload` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`version_id`) REFERENCES `note_versions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `note_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`note_id` text NOT NULL,
	`number` integer NOT NULL,
	`name` text NOT NULL,
	`content` text NOT NULL,
	`state` text NOT NULL,
	`trigger` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`note_id`) REFERENCES `notes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `note_version_note_number_idx` ON `note_versions` (`note_id`,`number`);--> statement-breakpoint
CREATE UNIQUE INDEX `note_version_note_number_unique` ON `note_versions` (`note_id`,`number`);--> statement-breakpoint
CREATE TABLE `note_views` (
	`workspace_id` text NOT NULL,
	`note_id` text NOT NULL,
	`user_id` text NOT NULL,
	`viewed_at` text NOT NULL,
	FOREIGN KEY (`note_id`) REFERENCES `notes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`,`user_id`) REFERENCES `members`(`workspace_id`,`user_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `note_view_user_note` ON `note_views` (`user_id`,`note_id`);--> statement-breakpoint
CREATE INDEX `note_view_recent` ON `note_views` (`note_id`,`viewed_at`);--> statement-breakpoint
CREATE INDEX `note_view_expiry` ON `note_views` (`viewed_at`);--> statement-breakpoint
CREATE TABLE `notes` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`locked` integer DEFAULT false NOT NULL,
	`parent_folder_id` text,
	`content` text NOT NULL,
	`deleted_at` text,
	`deleted_by` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "note_name_max_bytes" CHECK(length(cast("notes"."name" as blob)) <= 180)
);
--> statement-breakpoint
CREATE INDEX `note_workspace_parent_idx` ON `notes` (`workspace_id`,`parent_folder_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `note_active_sibling_name_unique` ON `notes` (`workspace_id`,case when "parent_folder_id" is null then '' else "parent_folder_id" end,lower("name")) WHERE "notes"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `notification_settings` (
	`user_id` text NOT NULL,
	`type` text NOT NULL,
	`app` integer DEFAULT true NOT NULL,
	`email` integer DEFAULT true NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notification_setting_user_type_unique` ON `notification_settings` (`user_id`,`type`);--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`workspace_id` text,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`body` text,
	`action_url` text,
	`resource_type` text,
	`resource_id` text,
	`data` text DEFAULT '{}' NOT NULL,
	`read_at` text,
	`archived_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `notification_user_created_idx` ON `notifications` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `notification_user_unread_idx` ON `notifications` (`user_id`,`created_at`) WHERE "notifications"."read_at" is null and "notifications"."archived_at" is null;--> statement-breakpoint
CREATE INDEX `notification_workspace_idx` ON `notifications` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `refs` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`source_note_id` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text,
	`raw_href` text NOT NULL,
	`resolved_path` text,
	`kind` text NOT NULL,
	`anchor_start` integer NOT NULL,
	`anchor_end` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_note_id`) REFERENCES `notes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ref_source_note_idx` ON `refs` (`source_note_id`);--> statement-breakpoint
CREATE INDEX `ref_target_idx` ON `refs` (`workspace_id`,`target_type`,`target_id`);--> statement-breakpoint
CREATE INDEX `ref_workspace_kind_idx` ON `refs` (`workspace_id`,`kind`);--> statement-breakpoint
CREATE TABLE `shares` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`resource_type` text NOT NULL,
	`resource_id` text NOT NULL,
	`grantee_type` text NOT NULL,
	`grantee_id` text NOT NULL,
	`access_level` text NOT NULL,
	`created_by_user_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`invite_id` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `share_resource_grantee_unique` ON `shares` (`workspace_id`,`resource_type`,`resource_id`,`grantee_type`,`grantee_id`);--> statement-breakpoint
CREATE INDEX `share_workspace_resource_idx` ON `shares` (`workspace_id`,`resource_type`,`resource_id`);--> statement-breakpoint
CREATE INDEX `share_workspace_grantee_idx` ON `shares` (`workspace_id`,`grantee_type`,`grantee_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `share_invite_unique` ON `shares` (`invite_id`);--> statement-breakpoint
CREATE TABLE `visits` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`resource_type` text NOT NULL,
	`resource_id` text NOT NULL,
	`visited_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `visit_user_workspace_resource_unique` ON `visits` (`user_id`,`workspace_id`,`resource_type`,`resource_id`);--> statement-breakpoint
CREATE INDEX `visit_user_visited_idx` ON `visits` (`user_id`,`visited_at`);--> statement-breakpoint
CREATE INDEX `visit_user_workspace_visited_idx` ON `visits` (`user_id`,`workspace_id`,`visited_at`);--> statement-breakpoint
CREATE TABLE `workspace_connections` (
	`workspace_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`last_used_at` text,
	`blocked_at` text,
	`blocked_by` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_connection_unique` ON `workspace_connections` (`workspace_id`,`agent_id`);--> statement-breakpoint
CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`created_by_user_id` text NOT NULL,
	`handle` text NOT NULL,
	`name` text NOT NULL,
	`image` text,
	`suspended_at` text,
	`suspended_by_user_id` text,
	`suspension_reason` text,
	`config` text DEFAULT '{}' NOT NULL,
	`default` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_handle_unique` ON `workspaces` (`handle`);--> statement-breakpoint
CREATE INDEX `workspace_creator_default_idx` ON `workspaces` (`created_by_user_id`,`default`);--> statement-breakpoint
CREATE TABLE `account` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`user_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` integer,
	`refresh_token_expires_at` integer,
	`scope` text,
	`password` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `account_userId_idx` ON `account` (`user_id`);--> statement-breakpoint
CREATE TABLE `api_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`prefix` text NOT NULL,
	`token_hash` text NOT NULL,
	`scopes` text NOT NULL,
	`last_used_at` text,
	`revoked_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_token_hash_unique` ON `api_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `api_token_user_idx` ON `api_tokens` (`user_id`);--> statement-breakpoint
CREATE INDEX `api_token_prefix_idx` ON `api_tokens` (`prefix`);--> statement-breakpoint
CREATE TABLE `oauth_access_token` (
	`id` text PRIMARY KEY NOT NULL,
	`token` text,
	`client_id` text NOT NULL,
	`session_id` text,
	`user_id` text,
	`reference_id` text,
	`authorization_code_id` text,
	`resources` text,
	`requested_user_info_claims` text,
	`refresh_id` text,
	`expires_at` integer,
	`created_at` integer,
	`revoked` integer,
	`confirmation` text,
	`scopes` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauth_access_token_token_unique` ON `oauth_access_token` (`token`);--> statement-breakpoint
CREATE TABLE `oauth_client` (
	`id` text PRIMARY KEY NOT NULL,
	`client_id` text NOT NULL,
	`client_secret` text,
	`client_discovery_id` text,
	`disabled` integer,
	`skip_consent` integer,
	`enable_end_session` integer,
	`subject_type` text,
	`scopes` text,
	`client_credentials_scopes` text,
	`user_id` text,
	`created_at` integer,
	`updated_at` integer,
	`name` text,
	`uri` text,
	`icon` text,
	`contacts` text,
	`tos` text,
	`policy` text,
	`software_id` text,
	`software_version` text,
	`software_statement` text,
	`redirect_uris` text NOT NULL,
	`post_logout_redirect_uris` text,
	`backchannel_logout_uri` text,
	`backchannel_logout_session_required` integer,
	`token_endpoint_auth_method` text,
	`application_type` text,
	`jwks` text,
	`jwks_uri` text,
	`grant_types` text,
	`response_types` text,
	`require_p_k_c_e` integer,
	`dpop_bound_access_tokens` integer,
	`reference_id` text,
	`metadata` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauth_client_client_id_unique` ON `oauth_client` (`client_id`);--> statement-breakpoint
CREATE TABLE `oauth_client_assertion` (
	`id` text PRIMARY KEY NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `oauth_client_resource` (
	`id` text PRIMARY KEY NOT NULL,
	`client_id` text NOT NULL,
	`resource_id` text NOT NULL,
	`metadata` text,
	`created_at` integer
);
--> statement-breakpoint
CREATE TABLE `oauth_consent` (
	`id` text PRIMARY KEY NOT NULL,
	`client_id` text NOT NULL,
	`user_id` text,
	`reference_id` text,
	`resources` text,
	`requested_user_info_claims` text,
	`scopes` text NOT NULL,
	`created_at` integer,
	`updated_at` integer
);
--> statement-breakpoint
CREATE TABLE `oauth_refresh_token` (
	`id` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`client_id` text NOT NULL,
	`session_id` text,
	`user_id` text NOT NULL,
	`reference_id` text,
	`authorization_code_id` text,
	`resources` text,
	`requested_user_info_claims` text,
	`expires_at` integer,
	`created_at` integer,
	`revoked` integer,
	`rotated_at` integer,
	`rotation_replay_response` text,
	`rotation_replay_expires_at` integer,
	`auth_time` integer,
	`confirmation` text,
	`scopes` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauth_refresh_token_token_unique` ON `oauth_refresh_token` (`token`);--> statement-breakpoint
CREATE TABLE `oauth_resource` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`name` text NOT NULL,
	`access_token_ttl` integer,
	`refresh_token_ttl` integer,
	`signing_algorithm` text,
	`signing_key_id` text,
	`allowed_scopes` text,
	`custom_claims` text,
	`dpop_bound_access_tokens_required` integer,
	`disabled` integer,
	`created_at` integer,
	`updated_at` integer,
	`policy_version` integer,
	`metadata` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauth_resource_identifier_unique` ON `oauth_resource` (`identifier`);--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY NOT NULL,
	`expires_at` integer NOT NULL,
	`token` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`user_id` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_token_unique` ON `session` (`token`);--> statement-breakpoint
CREATE INDEX `session_userId_idx` ON `session` (`user_id`);--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`handle` text,
	`default_workspace_id` text,
	`config` text DEFAULT '{}' NOT NULL,
	`email_verified` integer DEFAULT false NOT NULL,
	`image` text,
	`suspended_at` integer,
	`suspended_by_user_id` text,
	`suspension_reason` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`share_views_since` text DEFAULT '1970-01-01T00:00:00.000Z'
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_email_unique` ON `user` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `user_handle_unique` ON `user` (`handle`);--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `verification_identifier_idx` ON `verification` (`identifier`);
--> statement-breakpoint

-- Directory transactions and maintenance
CREATE TABLE maintenance_locks(name TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL);
--> statement-breakpoint
-- A stale read attempts an impossible insert, aborting the entire D1 batch.
-- Successful checks select no rows. This table can never contain data.
CREATE TABLE transaction_checks (
  stale INTEGER NOT NULL CONSTRAINT transaction_read_conflict CHECK (0)
);
--> statement-breakpoint

-- Full-text search
CREATE VIRTUAL TABLE note_search USING fts5(name, content, content='notes', content_rowid='rowid');
--> statement-breakpoint
CREATE TRIGGER note_search_insert AFTER INSERT ON notes BEGIN
  INSERT INTO note_search(rowid, name, content) VALUES (new.rowid, new.name, new.content);
END;
--> statement-breakpoint
CREATE TRIGGER note_search_delete AFTER DELETE ON notes BEGIN
  INSERT INTO note_search(note_search, rowid, name, content) VALUES ('delete', old.rowid, old.name, old.content);
END;
--> statement-breakpoint
CREATE TRIGGER note_search_update AFTER UPDATE OF name, content ON notes BEGIN
  INSERT INTO note_search(note_search, rowid, name, content) VALUES ('delete', old.rowid, old.name, old.content);
  INSERT INTO note_search(rowid, name, content) VALUES (new.rowid, new.name, new.content);
END;
--> statement-breakpoint

-- Idempotent Drive uploads
CREATE TABLE sync_creates (
  device TEXT NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
  operation TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  note_id TEXT NOT NULL,
  PRIMARY KEY (device, operation)
);
--> statement-breakpoint
CREATE TABLE sync_attachment_creates (
  device TEXT NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
  operation TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  file_id TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  PRIMARY KEY (device, operation)
);
--> statement-breakpoint

-- Workspace change journal
CREATE TABLE workspace_changes (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  kind TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  parent_id TEXT,
  name TEXT,
  action TEXT NOT NULL,
  PRIMARY KEY (workspace_id, revision)
);
--> statement-breakpoint
CREATE INDEX change_by_entry ON workspace_changes(workspace_id, kind, entry_id, revision);
--> statement-breakpoint
-- Keep structural lookups independent of unrelated notes being edited.
CREATE INDEX change_by_structure ON workspace_changes(workspace_id, revision)
  WHERE kind <> 'note' OR action <> 'edit';
--> statement-breakpoint
CREATE TRIGGER notes_journal_insert AFTER INSERT ON notes
BEGIN
  INSERT INTO workspace_changes
    SELECT NEW.workspace_id, coalesce(max(revision), 0) + 1, 'note', NEW.id, NEW.parent_folder_id, NEW.name,
           CASE WHEN NEW.deleted_at IS NULL THEN 'create' ELSE 'trash' END
    FROM workspace_changes WHERE workspace_id=NEW.workspace_id;
END;
--> statement-breakpoint
CREATE TRIGGER notes_journal_update AFTER UPDATE ON notes
WHEN EXISTS (SELECT 1 FROM workspaces WHERE id=NEW.workspace_id)
 AND (NEW.parent_folder_id IS NOT OLD.parent_folder_id
      OR NEW.name IS NOT OLD.name
      OR NEW.deleted_at IS NOT OLD.deleted_at
      OR NEW.content IS NOT OLD.content
      OR NEW.locked IS NOT OLD.locked)
BEGIN
  INSERT INTO workspace_changes
    SELECT NEW.workspace_id, coalesce(max(revision), 0) + 1, 'note', NEW.id, NEW.parent_folder_id, NEW.name,
           CASE WHEN NEW.deleted_at IS NOT NULL THEN 'trash'
                 WHEN OLD.deleted_at IS NOT NULL THEN 'restore'
                 WHEN NEW.parent_folder_id IS NOT OLD.parent_folder_id OR NEW.name IS NOT OLD.name THEN 'move'
                 ELSE 'edit' END
    FROM workspace_changes WHERE workspace_id=NEW.workspace_id;
END;
--> statement-breakpoint
CREATE TRIGGER notes_journal_delete AFTER DELETE ON notes
WHEN EXISTS (SELECT 1 FROM workspaces WHERE id=OLD.workspace_id)
BEGIN
  INSERT INTO workspace_changes
    SELECT OLD.workspace_id, coalesce(max(revision), 0) + 1, 'note', OLD.id, NULL, NULL,
           'purge'
    FROM workspace_changes WHERE workspace_id=OLD.workspace_id;
  DELETE FROM workspace_changes
    WHERE workspace_id=OLD.workspace_id AND kind='note' AND entry_id=OLD.id AND action <> 'purge';
END;
--> statement-breakpoint
CREATE TRIGGER folders_journal_insert AFTER INSERT ON folders
BEGIN
  INSERT INTO workspace_changes
    SELECT NEW.workspace_id, coalesce(max(revision), 0) + 1, 'folder', NEW.id, NEW.parent_folder_id, NEW.name,
           CASE WHEN NEW.deleted_at IS NULL THEN 'create' ELSE 'trash' END
    FROM workspace_changes WHERE workspace_id=NEW.workspace_id;
END;
--> statement-breakpoint
CREATE TRIGGER folders_journal_update AFTER UPDATE ON folders
WHEN EXISTS (SELECT 1 FROM workspaces WHERE id=NEW.workspace_id)
 AND (NEW.parent_folder_id IS NOT OLD.parent_folder_id
      OR NEW.name IS NOT OLD.name
      OR NEW.deleted_at IS NOT OLD.deleted_at)
BEGIN
  INSERT INTO workspace_changes
    SELECT NEW.workspace_id, coalesce(max(revision), 0) + 1, 'folder', NEW.id, NEW.parent_folder_id, NEW.name,
           CASE WHEN NEW.deleted_at IS NOT NULL THEN 'trash'
                 WHEN OLD.deleted_at IS NOT NULL THEN 'restore'
                 WHEN NEW.parent_folder_id IS NOT OLD.parent_folder_id OR NEW.name IS NOT OLD.name THEN 'move'
                 ELSE 'edit' END
    FROM workspace_changes WHERE workspace_id=NEW.workspace_id;
END;
--> statement-breakpoint
CREATE TRIGGER folders_journal_delete AFTER DELETE ON folders
WHEN EXISTS (SELECT 1 FROM workspaces WHERE id=OLD.workspace_id)
BEGIN
  INSERT INTO workspace_changes
    SELECT OLD.workspace_id, coalesce(max(revision), 0) + 1, 'folder', OLD.id, NULL, NULL,
           'purge'
    FROM workspace_changes WHERE workspace_id=OLD.workspace_id;
  DELETE FROM workspace_changes
    WHERE workspace_id=OLD.workspace_id AND kind='folder' AND entry_id=OLD.id AND action <> 'purge';
END;
--> statement-breakpoint
CREATE TRIGGER files_journal_insert AFTER INSERT ON files
BEGIN
  INSERT INTO workspace_changes
    SELECT NEW.workspace_id, coalesce(max(revision), 0) + 1, 'file', NEW.id, NEW.parent_folder_id, NEW.name,
           CASE WHEN NEW.deleted_at IS NULL THEN 'create' ELSE 'trash' END
    FROM workspace_changes WHERE workspace_id=NEW.workspace_id;
END;
--> statement-breakpoint
CREATE TRIGGER files_journal_update AFTER UPDATE ON files
WHEN EXISTS (SELECT 1 FROM workspaces WHERE id=NEW.workspace_id)
 AND (NEW.parent_folder_id IS NOT OLD.parent_folder_id
      OR NEW.name IS NOT OLD.name
      OR NEW.deleted_at IS NOT OLD.deleted_at
      OR NEW.size IS NOT OLD.size
      OR NEW.storage_key IS NOT OLD.storage_key
      OR NEW.state IS NOT OLD.state
      OR NEW.path IS NOT OLD.path)
BEGIN
  INSERT INTO workspace_changes
    SELECT NEW.workspace_id, coalesce(max(revision), 0) + 1, 'file', NEW.id, NEW.parent_folder_id, NEW.name,
           CASE WHEN NEW.deleted_at IS NOT NULL THEN 'trash'
                 WHEN OLD.deleted_at IS NOT NULL THEN 'restore'
                 WHEN NEW.parent_folder_id IS NOT OLD.parent_folder_id OR NEW.name IS NOT OLD.name THEN 'move'
                 ELSE 'edit' END
    FROM workspace_changes WHERE workspace_id=NEW.workspace_id;
END;
--> statement-breakpoint
CREATE TRIGGER files_journal_delete AFTER DELETE ON files
WHEN EXISTS (SELECT 1 FROM workspaces WHERE id=OLD.workspace_id)
BEGIN
  INSERT INTO workspace_changes
    SELECT OLD.workspace_id, coalesce(max(revision), 0) + 1, 'file', OLD.id, NULL, NULL,
           'purge'
    FROM workspace_changes WHERE workspace_id=OLD.workspace_id;
  DELETE FROM workspace_changes
    WHERE workspace_id=OLD.workspace_id AND kind='file' AND entry_id=OLD.id AND action <> 'purge';
END;
--> statement-breakpoint

-- Journal retention
-- Keep the last 4096 sequence numbers plus the current revision of every
-- surviving entry, including trash. Devices always reconcile a full manifest.
CREATE TRIGGER trim_workspace_changes AFTER INSERT ON workspace_changes
WHEN NEW.revision > 4096
BEGIN
  -- A previous head may already be outside the window when a quiet file changes.
  DELETE FROM workspace_changes
  WHERE workspace_id = NEW.workspace_id AND kind = NEW.kind AND entry_id = NEW.entry_id
    AND revision <= NEW.revision - 4096;

  -- Inspect only the sequence leaving the window, even on large workspaces.
  DELETE FROM workspace_changes
  WHERE workspace_id = NEW.workspace_id AND revision = NEW.revision - 4096
    AND (action = 'purge' OR EXISTS (
      SELECT 1 FROM workspace_changes AS newer
      WHERE newer.workspace_id = NEW.workspace_id
        AND newer.kind = workspace_changes.kind AND newer.entry_id = workspace_changes.entry_id
        AND newer.revision > workspace_changes.revision
    ));
END;
--> statement-breakpoint

-- Stamp both old and new ancestor folders before journal cleanup.
CREATE TRIGGER drive_folder_change BEFORE INSERT ON workspace_changes
BEGIN
  INSERT INTO drive_folder_heads(folder_id, revision, structure)
  SELECT id, NEW.revision,
    CASE WHEN NEW.kind='folder' OR NEW.action NOT IN ('create','edit') THEN NEW.revision ELSE 0 END
  FROM (
    WITH RECURSIVE ancestors(id) AS (
      SELECT NEW.parent_id
      UNION SELECT (SELECT parent_id FROM workspace_changes
        WHERE workspace_id=NEW.workspace_id AND kind=NEW.kind AND entry_id=NEW.entry_id
        ORDER BY revision DESC LIMIT 1)
      UNION SELECT f.parent_folder_id FROM folders f JOIN ancestors a ON f.id=a.id
        WHERE f.workspace_id=NEW.workspace_id
    )
    SELECT f.id FROM ancestors a JOIN folders f ON f.id=a.id WHERE f.workspace_id=NEW.workspace_id
  ) WHERE true ON CONFLICT(folder_id) DO UPDATE SET revision=excluded.revision,
    structure=max(drive_folder_heads.structure, excluded.structure);
END;
