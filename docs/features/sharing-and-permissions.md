# Sharing and permissions

Classy uses workspace membership as the broad access layer and resource shares as the exception layer for specific notes/folders. Files do not have direct shares; root files use workspace membership and nested files inherit parent-folder access.

The note header reflects the direct **Anyone with the link** setting for people who manage sharing. The users icon means Restricted and the globe means anyone with the link can view, comment or edit. A generic share icon appears while the setting is unknown.

## Concepts

- Workspace members can access the whole workspace.
- Resource shares grant access to one note or folder, including folder descendants.
- Shared access is represented as `accessKind = shared` with no workspace role; it is not a guest/member role.
- Public shares are represented as resource shares with `granteeType = public` and `granteeId = *`.
- Email invitations grant immediate access to a matching verified account. Multiple addresses are validated together. A partial failure keeps the failed and remaining addresses for retry.
- Other addresses stay pending until a verified sign-in matches. Acceptance rechecks identity, expiry and capacity in the transaction that creates the grant. If a workspace cannot accept another member, sign-in still completes and the invite stays pending.
- Pending invite emails link to `/invites/:inviteId`; existing-user invite emails link directly to the workspace/note/folder.
- Wrong-account invite access fails closed with a wrong-account state and does not disclose the invited email.
- When removing a member, an admin can also revoke shares, public links and pending invitations created by that member in this workspace. The option defaults to off. Removing membership preserves items shared directly with the former member by others. Demoting a member leaves delegated access intact.

## Public note links

With **Anyone with the link** enabled on a note or an ancestor folder, signed-out visitors can read the saved Markdown at the regular note URL. The public page omits images, workspace navigation, comments and account details. Signing in enables the actions allowed by the grant. Sharing a folder makes its descendant notes readable by link.

Revocation takes effect on the next request. Readers may retain content already displayed. A private note, a missing note and an invalid workspace handle all take signed-out readers to login.

## Access levels

| Access | Meaning |
| --- | --- |
| `view` | Read resource. |
| `comment` | Read resource and create/reply to comments; above view but below edit. |
| `edit` | Edit content/name and create children inside editable folders. |
| `full_access` | Structural/admin access for that resource: move, delete, share. |

Workspace membership and resource `full_access` are not the same concept. A member has full workspace-tree access through their workspace role. `full_access` is a resource share level used for note/folder grants, especially for shared-only users.

Account connections are limited by current user access, selected workspaces and workspace policy. See [Connections](./agents.md).

## Workspace roles

| Role | Workspace access | Manage members | Manage workspace profile | Delete workspace |
| --- | --- | --- | --- | --- |
| owner | Full workspace | Yes | Yes | Yes |
| admin | Full workspace | Yes | No | No |
| member | Full workspace | No | No | No |

## Resource capabilities

| Capability | Member | Shared `view` | Shared `comment` | Shared `edit` | Shared `full_access` |
| --- | --- | --- | --- | --- | --- |
| Read | Yes | Yes | Yes | Yes | Yes |
| Comment | Yes | No | Yes | Yes | Yes |
| Favorite | Yes | Yes | Yes | Yes | Yes |
| Rename | Yes | No | No | Yes | Yes |
| Edit note content | Yes | No | No | Yes | Yes |
| Lock note | Yes | No | No | Yes | Yes |
| Create note/folder in folder | Yes | No | No | Yes | Yes |
| Duplicate note | Yes | No | No | Only if destination parent is editable | Yes |
| Move | Yes | No | No | No | Yes |
| Delete | Yes | No | No | No | Yes |
| Share | Yes | No | No | No | Yes |

Files are currently managed through workspace or parent-folder access. File-level sharing should reuse the same access vocabulary only if product requirements call for sharing files independently from notes/folders.

Sharing a note does not grant file upload or arbitrary referenced-file access. A shared-only user or note-scoped agent can reserve/upload files only when the destination folder is independently editable through a folder or workspace scope. Generated file paths in shared-only responses are relative to the visible shared tree.

## Trash permissions

- Workspace members can see, trash and restore items throughout the workspace.
- Shared-only users need `full_access` on a note or folder to trash or restore it. For nested files, check the parent folder. Root files require membership.
- Shared Trash uses the full-access subtree for restoring items and the visible subtree for displaying paths. Hidden ancestor names and IDs stay private. Only restorable note previews are loaded.
- Guests who rely on an inherited grant must restore the parent first. A direct full-access share on a note or folder lets them restore that entry to the root.
- Permanent deletion requires the workspace owner or admin role for notes, folders and files.

## Shared workspace view

Shared-only users see a filtered workspace view:

- Directly shared notes appear at the workspace root.
- Directly shared folders appear at the workspace root.
- Folder shares include descendants under that shared folder.
- Ancestor folders outside the shared resource are not exposed.
- Overlapping shares collapse under the highest shared ancestor to avoid duplicated tree entries.

## Implementation pointers

- `packages/server/src/workspace/permissions.ts`: role normalization, access-level checks, resource access requirements, and base capability mapping.
- `packages/server/src/workspace/view.ts`: workspace view loading, shared workspace projection, and default/visit route resolution.
- `packages/server/src/workspace/service.ts`: workspace ownership, creation, listing, and membership primitives.
- `packages/server/src/workspace/entry.ts`: sibling-name allocation, root/folder entry creation, and folder subtree trash behavior.
- `packages/server/src/workspace/note.ts`: note CRUD, trash/restore/permanent delete, and note-level permission enforcement.
- `packages/server/src/workspace/folder.ts`: folder CRUD, tree moves, trash/restore/permanent delete, and folder-level permission enforcement.
- `packages/server/src/workspace/trash.ts`: trash listing for members and scoped `full_access` shared users.
- `packages/server/src/workspace/metadata.ts`: favorite state and per-resource capability metadata.
- `packages/server/src/workspace/shared-view.ts`: shared-resource projection helpers used by workspace view loading.
- `packages/server/src/shares/service.ts`: direct resource sharing, public sharing, and pending invite listing.
- `packages/server/src/comments/service.ts`: note comment thread/message listing and writes with note-level access checks.
- `packages/server/src/invites/service.ts`: email-based immediate grants, pending invites, invite landing context, and invite claiming.
