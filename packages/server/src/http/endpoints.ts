import { endpoint as desktopEndpoint } from './routes/desktop'
import { endpoint as discoveryEndpoint } from './routes/discovery'
import { endpoint as adminAuditEventsEndpoint } from './routes/admin/audit-events'
import { endpoint as adminUsersEndpoint } from './routes/admin/users'
import { endpoint as adminWorkspacesEndpoint } from './routes/admin/workspaces'
import { endpoint as agentFoldersEndpoint } from './routes/agent/folders'
import { endpoint as agentMeEndpoint } from './routes/agent/me'
import { endpoint as agentNotesEndpoint } from './routes/agent/notes'
import { endpoint as agentResourcesEndpoint } from './routes/agent/resources'
import { endpoint as agentSearchEndpoint } from './routes/agent/search'
import { endpoint as authEndpoint } from './routes/auth/$'
import { endpoint as eventsEndpoint } from './routes/events'
import { endpoint as healthEndpoint } from './routes/health'
import { endpoint as onboardingEndpoint } from './routes/onboarding'
import { endpoint as previewEndpoint } from './routes/preview'
import { endpoint as readyEndpoint } from './routes/ready'
import { endpoint as userEndpoint } from './routes/user'
import { endpoint as userAgentsEndpoint } from './routes/user/agents'
import { endpoint as userAvatarEndpoint } from './routes/user/avatar'
import { endpoint as noteViewsEndpoint } from './routes/user/note-views'
import { endpoint as userConfigEndpoint } from './routes/user/config'
import { endpoint as userExportsEndpoint } from './routes/user/exports'
import { endpoint as userNotificationsEndpoint } from './routes/user/notifications'
import { endpoint as workspacesEndpoint } from './routes/workspaces'
import { endpoint as adminUsersUserIdSuspensionEndpoint } from './routes/admin/users/$userId/suspension'
import { endpoint as adminWorkspacesWorkspaceIdSuspensionEndpoint } from './routes/admin/workspaces/$workspaceId/suspension'
import { endpoint as agentNotesNoteIdEndpoint } from './routes/agent/notes/$noteId'
import { endpoint as agentNotesNoteIdCommentsEndpoint } from './routes/agent/notes/$noteId/comments'
import { endpoint as agentNotesNoteIdEditsEndpoint } from './routes/agent/notes/$noteId/edits'
import { endpoint as agentNotesNoteIdEventsAckEndpoint } from './routes/agent/notes/$noteId/events/ack'
import { endpoint as agentNotesNoteIdEventsPendingEndpoint } from './routes/agent/notes/$noteId/events/pending'
import { endpoint as agentNotesNoteIdEventsStreamEndpoint } from './routes/agent/notes/$noteId/events/stream'
import { endpoint as agentNotesNoteIdOpsEndpoint } from './routes/agent/notes/$noteId/ops'
import { endpoint as agentNotesNoteIdPresenceEndpoint } from './routes/agent/notes/$noteId/presence'
import { endpoint as agentNotesNoteIdSnapshotEndpoint } from './routes/agent/notes/$noteId/snapshot'
import { endpoint as agentNotesNoteIdStateEndpoint } from './routes/agent/notes/$noteId/state'
import { endpoint as avatarsFileEndpoint } from './routes/avatars/$file'
import { endpoint as collabNoteIdEndpoint } from './routes/collab/$noteId'
import { endpoint as collabNoteIdSessionEndpoint } from './routes/collab/$noteId/session'
import { endpoint as invitesInviteIdEndpoint } from './routes/invites/$inviteId'
import { endpoint as workspacesWorkspaceIdEndpoint } from './routes/workspaces/$workspaceId'
import { endpoint as workspacesWorkspaceIdAvatarEndpoint } from './routes/workspaces/$workspaceId/avatar'
import { endpoint as workspacesWorkspaceIdEntriesEndpoint } from './routes/workspaces/$workspaceId/entries'
import { endpoint as workspacesWorkspaceIdExportsEndpoint } from './routes/workspaces/$workspaceId/exports'
import { endpoint as workspacesWorkspaceIdFavoritesEndpoint } from './routes/workspaces/$workspaceId/favorites'
import { endpoint as workspacesWorkspaceIdFilesReserveEndpoint } from './routes/workspaces/$workspaceId/files/reserve'
import { endpoint as workspacesWorkspaceIdFilesResolveEndpoint } from './routes/workspaces/$workspaceId/files/resolve'
import { endpoint as workspacesWorkspaceIdFoldersEndpoint } from './routes/workspaces/$workspaceId/folders'
import { endpoint as workspacesWorkspaceIdImportsEndpoint } from './routes/workspaces/$workspaceId/imports'
import { endpoint as workspacesWorkspaceIdInvitesEndpoint } from './routes/workspaces/$workspaceId/invites'
import { endpoint as workspacesWorkspaceIdLeaveEndpoint } from './routes/workspaces/$workspaceId/leave'
import { endpoint as workspacesWorkspaceIdNotesEndpoint } from './routes/workspaces/$workspaceId/notes'
import { endpoint as workspacesWorkspaceIdHeadingsEndpoint } from './routes/workspaces/$workspaceId/headings'
import { endpoint as workspacesWorkspaceIdSearchEndpoint } from './routes/workspaces/$workspaceId/search'
import {endpoint as workspaceConnectionsEndpoint} from './routes/workspaces/$workspaceId/connections'
import { endpoint as workspacesWorkspaceIdSettingsEndpoint } from './routes/workspaces/$workspaceId/settings'
import { endpoint as workspacesWorkspaceIdTrashEndpoint } from './routes/workspaces/$workspaceId/trash'
import { endpoint as workspacesWorkspaceIdUploadsEndpoint } from './routes/workspaces/$workspaceId/uploads'
import { endpoint as workspacesWorkspaceIdExportsExportIdContentEndpoint } from './routes/workspaces/$workspaceId/exports/$exportId/content'
import { endpoint as workspacesWorkspaceIdFilesFileIdEndpoint } from './routes/workspaces/$workspaceId/files/$fileId'
import { endpoint as workspacesWorkspaceIdFilesFileIdContentEndpoint } from './routes/workspaces/$workspaceId/files/$fileId/content'
import { endpoint as workspacesWorkspaceIdFilesFileIdRefsEndpoint } from './routes/workspaces/$workspaceId/files/$fileId/refs'
import { endpoint as workspacesWorkspaceIdFoldersFolderIdEndpoint } from './routes/workspaces/$workspaceId/folders/$folderId'
import { endpoint as workspacesWorkspaceIdFoldersFolderIdSharesEndpoint } from './routes/workspaces/$workspaceId/folders/$folderId/shares'
import { endpoint as workspacesWorkspaceIdInvitesInviteIdRevokeEndpoint } from './routes/workspaces/$workspaceId/invites/$inviteId/revoke'
import { endpoint as workspacesWorkspaceIdInvitesInviteIdRoleEndpoint } from './routes/workspaces/$workspaceId/invites/$inviteId/role'
import { endpoint as workspacesWorkspaceIdMembersMemberIdRemoveEndpoint } from './routes/workspaces/$workspaceId/members/$memberId/remove'
import { endpoint as workspacesWorkspaceIdMembersMemberIdRoleEndpoint } from './routes/workspaces/$workspaceId/members/$memberId/role'
import { endpoint as workspacesWorkspaceIdNotesNoteIdEndpoint } from './routes/workspaces/$workspaceId/notes/$noteId'
import { endpoint as workspacesWorkspaceIdNotesNoteIdCommentsEndpoint } from './routes/workspaces/$workspaceId/notes/$noteId/comments'
import { endpoint as workspacesWorkspaceIdNotesNoteIdDuplicateEndpoint } from './routes/workspaces/$workspaceId/notes/$noteId/duplicate'
import { endpoint as workspacesWorkspaceIdNotesNoteIdEventsEndpoint } from './routes/workspaces/$workspaceId/notes/$noteId/events'
import { endpoint as workspacesWorkspaceIdNotesNoteIdHistoryEndpoint } from './routes/workspaces/$workspaceId/notes/$noteId/history'
import { endpoint as workspacesWorkspaceIdNotesNoteIdRefsEndpoint } from './routes/workspaces/$workspaceId/notes/$noteId/refs'
import { endpoint as workspacesWorkspaceIdNotesNoteIdSharesEndpoint } from './routes/workspaces/$workspaceId/notes/$noteId/shares'

export const endpoints = [
  discoveryEndpoint,
  adminAuditEventsEndpoint,
  adminUsersEndpoint,
  adminWorkspacesEndpoint,
  agentFoldersEndpoint,
  agentMeEndpoint,
  agentNotesEndpoint,
  agentResourcesEndpoint,
  agentSearchEndpoint,
  authEndpoint,
  desktopEndpoint,
  eventsEndpoint,
  healthEndpoint,
  onboardingEndpoint,
  previewEndpoint,
  readyEndpoint,
  userEndpoint,
  userAgentsEndpoint,
  userAvatarEndpoint,
  userConfigEndpoint,
  noteViewsEndpoint,
  userExportsEndpoint,
  userNotificationsEndpoint,
  workspacesEndpoint,
  adminUsersUserIdSuspensionEndpoint,
  adminWorkspacesWorkspaceIdSuspensionEndpoint,
  agentNotesNoteIdEndpoint,
  agentNotesNoteIdCommentsEndpoint,
  agentNotesNoteIdEditsEndpoint,
  agentNotesNoteIdEventsAckEndpoint,
  agentNotesNoteIdEventsPendingEndpoint,
  agentNotesNoteIdEventsStreamEndpoint,
  agentNotesNoteIdOpsEndpoint,
  agentNotesNoteIdPresenceEndpoint,
  agentNotesNoteIdSnapshotEndpoint,
  agentNotesNoteIdStateEndpoint,
  avatarsFileEndpoint,
  collabNoteIdEndpoint,
  collabNoteIdSessionEndpoint,
  invitesInviteIdEndpoint,
  workspacesWorkspaceIdEndpoint,
  workspacesWorkspaceIdAvatarEndpoint,
  workspacesWorkspaceIdEntriesEndpoint,
  workspacesWorkspaceIdExportsEndpoint,
  workspacesWorkspaceIdFavoritesEndpoint,
  workspacesWorkspaceIdFilesReserveEndpoint,
  workspacesWorkspaceIdFilesResolveEndpoint,
  workspacesWorkspaceIdFoldersEndpoint,
  workspacesWorkspaceIdImportsEndpoint,
  workspacesWorkspaceIdInvitesEndpoint,
  workspacesWorkspaceIdLeaveEndpoint,
  workspacesWorkspaceIdNotesEndpoint,
  workspacesWorkspaceIdHeadingsEndpoint,
  workspacesWorkspaceIdSearchEndpoint,
  workspaceConnectionsEndpoint,
  workspacesWorkspaceIdSettingsEndpoint,
  workspacesWorkspaceIdTrashEndpoint,
  workspacesWorkspaceIdUploadsEndpoint,
  workspacesWorkspaceIdExportsExportIdContentEndpoint,
  workspacesWorkspaceIdFilesFileIdEndpoint,
  workspacesWorkspaceIdFilesFileIdContentEndpoint,
  workspacesWorkspaceIdFilesFileIdRefsEndpoint,
  workspacesWorkspaceIdFoldersFolderIdEndpoint,
  workspacesWorkspaceIdFoldersFolderIdSharesEndpoint,
  workspacesWorkspaceIdInvitesInviteIdRevokeEndpoint,
  workspacesWorkspaceIdInvitesInviteIdRoleEndpoint,
  workspacesWorkspaceIdMembersMemberIdRemoveEndpoint,
  workspacesWorkspaceIdMembersMemberIdRoleEndpoint,
  workspacesWorkspaceIdNotesNoteIdEndpoint,
  workspacesWorkspaceIdNotesNoteIdCommentsEndpoint,
  workspacesWorkspaceIdNotesNoteIdDuplicateEndpoint,
  workspacesWorkspaceIdNotesNoteIdEventsEndpoint,
  workspacesWorkspaceIdNotesNoteIdHistoryEndpoint,
  workspacesWorkspaceIdNotesNoteIdRefsEndpoint,
  workspacesWorkspaceIdNotesNoteIdSharesEndpoint,
]
