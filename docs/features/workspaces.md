# Navigation, Recents, and Trash

## Workspace navigation

Each workspace has its own notes, folders, files and members. Its handle is the first part of workspace URLs, as in `/acme`. Members can access the workspace by default. [Sharing a note or folder](sharing-and-permissions.md) can give someone access to that content without making them a member.

Open the user menu at the bottom of the sidebar for **Settings**, **Help** and **Notifications**. On the web, **Help → About Classy** shows the installed version and links to the website, [documentation](https://classy.md/docs) and support. In Editor the dialog shows the app version and build date. On Mac, open **Classy Editor → About Classy Editor**. On Windows and Linux, use **Help → About Classy**.

In a connected workspace, a dot on the avatar and the **Notifications** item indicates unread messages. Opening the user menu leaves them unread. Opening **Notifications** for three seconds marks them as read. You can also select a message or **Mark all as read**.

When there are no notes, files or folders, the workspace shows an illustration and offers to create the first note if the user has root creation permission. Trash shows its illustration only after a successful, unfiltered read with no items.

On desktop, Workspace and Settings fill the viewport with a single border between the sidebar and the page. Search is a sidebar action with a keyboard shortcut hint.

New note and New folder below Search in the sidebar create entries at the root. Both controls are disabled without root creation permission. Use the menu on a folder to create entries inside it. On wider layouts the title shows the immediate parent folder, with the full folder path available on hover.

## Workspace profile

Workspace settings explain default workspace restrictions and how to connect tools in separate banners. On narrow screens the illustrations disappear to leave room for the instructions and actions.

Owners can save the workspace name and handle independently with the inline Save button or Enter. The default workspace handle is managed in account settings. The default avatar uses the workspace initial on a solid color that stays the same when you rename the workspace. Click the workspace picture or drop an image onto it to replace it. Use the trash button and confirm to restore the default avatar. Picture changes save immediately and preserve unsaved text edits.

## Trash

Notes, folders, and files are soft-deleted.

- `deletedAt` marks the resource as trashed.
- Notes and folders record `deletedBy`; files currently record only `deletedAt`.
- Normal workspace views, search, sharing access checks, invite destinations, and collab persistence ignore trashed resources.
- Trashed resources are permanently purged after 30 days by the worker cleanup loop.
- Workspace deletion remains a hard delete and cascades through workspace-owned data.

Folder trashing is recursive:

- Trashing a folder marks the folder, descendant folders, notes and files as deleted.
- Parent links are preserved while trashed.
- A concurrent move, restore or purge makes an outdated request fail. The client refreshes before retry. Visits and outgoing links disappear in the same transaction as the entry.

Restore behavior:

- Restoring a note keeps its original parent if that parent exists and is not trashed.
- With a missing or trashed parent, members can restore at the root. A guest can do so only with a direct full-access share on the note or folder. Otherwise the parent must be restored first.
- Restoring a folder includes descendants removed with that folder. An earlier deletion stays in Trash.
- Name collisions are resolved with the existing sibling name allocation rule.

Deleted notes open in a read-only preview. Share, Updated, Comments and the actions menu stay visible but disabled. Word and character counts are dimmed when enabled.

Trash is opened from the workspace sidebar. It lists trashed notes, folders, and files for that workspace, supports search, and provides restore/permanent-delete actions.

Notes and files retain their normal page URLs in Trash. The file viewer requests deleted metadata and bytes separately, with the same access check as restoration. Ordinary embeds and agent requests cannot use the Trash preview to read a deleted file. Restoring keeps the page open. Permanent deletion from a file page returns to Trash. Folders have actions only.

See [Trash permissions](sharing-and-permissions.md#trash-permissions) for restoration and permanent deletion rules.

## Recents

Recents replace client-owned navigation memory for app landing and workspace landing.

Model:

```ts
visits
- userId
- workspaceId
- resourceType: "workspace" | "folder" | "note"
- resourceId
- visitedAt
```

Rules:

- Store IDs, not handles.
- Use handles only when generating canonical URLs.
- Keep the last 10 visits per `userId + workspaceId`.
- For `/`, use the latest visit for the user across workspaces.
- If the user has no visits, route to the user's default workspace root.
- For `/:workspaceHandle`, use the latest note or folder visit for that user within the workspace.
- If no workspace-scoped note or folder visit exists, stay on the workspace root.
- Destination routes own access, missing-resource, and trashed-resource handling; landing resolution does not skip through older visits.
- `localStorage` may hold UI preferences, but not authoritative landing state.

Deletion cleanup:

- Workspace hard delete should cascade recents by `workspaceId`.
- Note/folder trash removes affected visits immediately.
- Worker cleanup permanently deletes trashed notes, folders, and files once `deletedAt` is older than 30 days.
- File cleanup also deletes storage objects for purged files.
- Landing resolution does not delete stale or inaccessible visit rows.

## Recent note viewers

In **Activity**, **Recent viewers** shows the three most recent other workspace members who shared a view of this note. **Show more** reveals up to 20 members from the past 90 days. The web app and desktop Editor use the same list. Each row shows the member’s name, avatar and last view. Recents and shared views both require the loaded note to remain visible for 300 ms. Direct-share guests are excluded from both recording and viewing this list. API, MCP and Drive reads do not create views.

Each member has at most one timestamp per note, refreshed at most once every five minutes. Expired rows are hidden immediately and removed by maintenance. Leaving the workspace or permanently deleting the account or note removes the corresponding rows. Trashing and restoring a note preserves unexpired views.

Sharing is on by default. Turning it off in Preferences removes your shared views across workspaces. Turning it back on starts fresh. Private Recents stay separate and never populate this list.

## Open local files in Classy Editor

The desktop workspace picker puts **Local files** first, followed by a separator and the connected workspaces or **Sign in**. It is available at startup, during sign-in and from the workspace picker. A cold launch into Local files needs neither a session nor a reachable server. A server cannot list, edit or delete local files. Workspace Trash, shared activity and note views apply only to connected items.

**New note** (⌘N or Ctrl+N) starts a Markdown draft in memory. Until the first successful save, the header and file details suggest a `.md` name using the workspace title rules. **Save** opens the native picker with the current suggestion, or `Untitled.md` for an empty draft. Editing the heading after saving leaves the chosen name intact. A folder’s menu offers **New note** with that folder suggested and **New folder** with inline naming. A first save inside an open folder reveals the saved file in that tree. Elsewhere it adds a file shortcut.

In local Markdown, **Image** and **File** use the native picker. Dropping files on the editor inserts references at the drop position. Picking or dropping keeps originals in place. Pasted images are new files beside the saved note. Canceling first save cancels insertion. Visual mode displays supported images inline. Command-click (Mac) or Ctrl-click (Windows and Linux) opens a supported file preview without leaving the note.

File and folder selections, drops outside the Markdown editor and OS Markdown open requests populate **Files and folders**. Its actions appear on hover or keyboard focus and stay visible on touchscreens. Sort order and shortcuts belong to the OS user. Removing a top-level shortcut leaves the original in place. A failed refresh keeps existing shortcuts visible. On Mac, **Open…** (⌘O) accepts files and folders together. Windows and Linux use **Open file…** and **Open folder…**. A drop can include both. Hovering over an entry shows its full path. **Copy path** is available from the file header and the sidebar.

**Search** appears above workspace actions. Both workspaces share the search dialog. Prefixing a query with `>` limits it to actions without listing folders. Local search includes directly opened names and up to 50 further results. Filename hits precede case-insensitive text matches in saved UTF-8 Markdown and plain text files up to 2 MiB. Choosing a file expands its parent folders and refreshes any missing path segments. Choosing a folder expands it in the sidebar.

Workspaces and **Settings** share the same sidebar footer. The avatar opens the user menu. On desktop the server switch sits beside it. The user menu ends with a separator and **Sign in** or **Sign out**.

In **Local files**, the user menu keeps **Notifications** disabled and opens **Settings** at **Preferences**. Account controls are disabled when signed out. Local preferences keep workspace-only controls visible and disabled. Theme, editor summary, text size, default editor, slash commands and the formatting toolbar work offline.

The bundled editor supports Markdown in Visual or Markdown mode, UTF-8 text and supported media and PDF previews up to 64 MiB. The current document stays visible while the next file loads. On existing files, **Save** is enabled for unsaved edits when no operation is in progress. The header counts and Markdown outline include unsaved edits. Text files and previews share **File details**. Saved files show the available filesystem dates from the last successful open or save. A draft has no disk timestamps. **Updated** opens **File details** for files and **Activity** for workspace notes. The details toggle follows a separator at the right edge of the header. Local **Save** sits between the actions menu and the separator. A stale version blocks replacement. **Save as…** can still write a separate file. A refresh reloads a clean document and preserves a dirty editor. Copying the open document checks its saved version before reading bytes for the workspace. Leaving an edited document offers **Save**, **Discard** and **Cancel**. Canceling the destination picker or failing to save keeps the draft open. Unsupported files can be revealed in the OS file manager.

**Copy to workspace…** uses the signed-in user's permitted destinations. A successful copy opens the workspace item and removes a standalone shortcut. A file under an open folder remains listed. The original and the uploaded copy are independent. A drop onto a connected upload target requires confirmation. Dropping a folder opens it locally.

File sync belongs to each connected workspace. Its device grant survives sign-out. An offline notice is neutral, unresolved file issues are amber and a stopped connection is red. See [desktop sync](../development/desktop.md#connect-a-workspace).
