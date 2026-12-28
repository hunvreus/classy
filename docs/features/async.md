# Async work

Classy runs imports, exports, notification delivery, link repairs and retention cleanup in the background.

## Loading, errors and empty results

Classy shows a loading state until a read finishes. A successful read with zero items can show an empty state. Filtered lists explain when the current search has no matches. A failed read shows a safe explanation where the result would appear. During refreshes, existing rows remain visible alongside the failure.

For example, a temporary service failure while opening a note offers **Try again** in the workspace. A missing or inaccessible note shows **Note unavailable**. A failure that blocks the whole page can offer **Try again** and **Go home** together. Both actions stay on one row, including on mobile.

## Jobs

Durable background work is stored in `jobs`.

| Field | Contract |
| --- | --- |
| `queue` | Workers process `exports`, `imports`, `email`, `refs` and `cleanup`. |
| `type` | Job handler name, such as `export.create`, `import.create`, `notification.deliver` or `exports.cleanup`. |
| `status` | `queued`, `running`, `done`, `failed`, or `canceled`. |
| `payload` | Handler-owned JSON. Export jobs use `{ exportId }`; import jobs use `{ importId }`. |
| `priority`, `runAt` | Claim ordering. Higher priority wins, then older runnable jobs. |
| `attempts`, `maxAttempts` | Retry accounting. |
| `lockedBy`, `lockedUntil` | Worker lease. Stale `running` jobs can be reclaimed after the lease expires. |
| `lastError` | Last failure message, truncated before storage. |

Workers claim queued or expired jobs with a conditional SQLite update. Each side effect checks the lease owner and attempt. Failed jobs retry with exponential backoff and jitter.

Node runs the job queue in the app process. Cloudflare runs jobs on a schedule. If you set `WORKER_QUEUES` explicitly, include `refs` for link recovery.

A note has at most one pending link repair. A title change queues `refs.rename` and a move queues `refs.move`, which also repairs outbound paths. The change and job commit together. A crash or an unavailable source leaves work for the runner. Jobs retry up to ten attempts. Successful repairs remove the job. Inspect `lastError` on failed rows before retrying. A locked source or lost edit access produces a `ref.rewrite_conflict` event and leaves its text untouched. The index reflects the unchanged text.

## Exports

Exports are durable artifacts stored in `exports`.

Supported scopes:

- `workspace`: requires owner/admin-level workspace management access.
- `folder`: requires view access to the folder.

Supported formats:

- `markdown`: ZIP entries are Markdown files.
- `html`: ZIP entries are rendered HTML files.

Export status values:

| Status | Meaning |
| --- | --- |
| `queued` | Artifact row and job exist, but generation has not started or is retrying. |
| `running` | A worker is generating the ZIP. |
| `done` | ZIP is available at `storageKey`. |
| `failed` | Final attempt failed; `error` stores the failure message. |
| `expired` | Retention elapsed and stored ZIP was removed. |
| `canceled` | Reserved status; no user-facing cancel flow is currently documented. |

Generation rules:

- Resolve references against the original workspace names. Plan the ZIP paths before rewriting links, so folder names that become identical during sanitization still lead to distinct entries.
- Open attachment streams one at a time. A failure after a stream starts fails the job and prevents publication of a partial ZIP.
- Folder exports include the selected folder subtree.
- Workspace exports include active workspace notes, ready files, and active folders.
- Trashed resources are excluded.
- Ready files are included only when `includeFiles` is true.
- Markdown and HTML note entries rewrite included file links and embeds to archive-relative Markdown links so exported images and attachments resolve from the ZIP.
- The ZIP lists missing ready-file objects in `_export-warnings.txt`. An existing file with that name keeps it and the report gets a numbered suffix.
- Note content is read from the active collaboration room when the note is open; otherwise it uses stored `notes.content`.
- Completed exports expire after 7 days.

Access rules:

- Users can list and download their own exports.
- Workspace owner/admin can list and download workspace exports.
- Download requires `done` status and a storage key.

Node stores export ZIPs in the volume’s `exports` directory. Workers use R2. The download endpoint checks authorization and expiry before streaming the archive.

## Cleanup

The worker `cleanup` queue runs periodic retention cleanup.

- Export artifacts expire after their configured export retention.
- Cleanup removes stale transient uploads and unreferenced upload, import and export objects. The default orphan grace period is one day to allow an in-flight publication to finish.
- Trashed workspace notes, folders, and files are permanently deleted after 30 days.
- Purged files also delete their upload objects.

## Imports

Imports are durable workspace-scoped records stored in `imports`; job execution is stored in `jobs`.

Supported sources:

- `markdown`: accepts a zip of Markdown files and supported attachments.
- `obsidian`: accepts an Obsidian vault zip.

Import status values:

| Status | Meaning |
| --- | --- |
| `queued` | Import row and job exist, but processing has not started or is retrying. |
| `running` | A worker is parsing the ZIP and writing workspace entries. |
| `done` | Notes, folders, and supported attachments were imported. |
| `failed` | Final attempt failed; `error` stores the failure message. |

Import rules:

- `.md`, `.markdown`, `.mdown`, `.mkdn`, `.mkd`, and `.mdwn` files become notes.
- Archive folder paths are recreated directly under the selected destination folder.
- Supported attachments are imported when the workspace allows their file category.
- `.obsidian`, `.trash`, `.git`, and `__MACOSX` paths are ignored.
- Wikilinks, Markdown links, and embeds are rewritten when the target can be resolved unambiguously.
- Archive jobs persist destination IDs and names before writing. Retries reuse committed IDs and respect later renames. Each batch checks current destination access and validates its names against both notes and folders. Conflicts use the normal numeric suffix rule.
- Notes in one folder can share a batch of up to 16 notes and 512 KiB of Markdown. A larger note is written individually.
- If a later batch loses a name, the importer repairs links in earlier, untouched notes. It preserves edits and active collaboration state and reports links that need review.
- Normalized-equivalent source paths inside one archive are ambiguous; the first entry is kept and later entries are skipped with a warning.
- Unsupported, disabled, ambiguous, or unresolved entries are recorded as import warnings instead of failing the whole import.

The explicit import dialog accepts one Markdown or Obsidian ZIP archive. Desktop files can also be dropped on the workspace tree: workspace drops target the root, folder drops target that folder, and note or file drops target the entry's parent folder. Internal moves and desktop drops share the same visual destination treatment: the destination folder row is highlighted, or the workspace group label for root. Sidebar drops use a foreground upload request, not an import job. Loose ZIP files are not expanded by sidebar drops; archive imports use the explicit import flow.

Loose uploads require workspace membership at the root or edit access to the selected folder. Archive imports and import history require a workspace owner or admin. Import history excludes loose uploads and never exposes the internal destination allocation.

Import artifacts use the shared object-store boundary. Node uses the volume’s `imports` directory and Workers use R2. Completed imports remove the source artifact after successful processing.

## Notifications

The sidebar shows the last 100 unarchived notifications. Read and archive actions apply to one user. Each notification type has separate app and email preferences, enabled by default.

- `workspace.invited` and `resource.shared` announce new grants. Changing an existing share's permissions sends no new invitation. Pending invitations go to the invited address. Accepting one creates the in-app notification without sending a second invitation.
- `comment.mention` recognizes up to 25 distinct @handles per new message. `comment.reply` reaches previous participants. The author is excluded and a mention takes precedence over a reply. Recipients must still have access through membership or a direct or inherited share. Public links alone do not qualify.
- `export.completed` links to the finished export. Failed exports show their status in export history. `import.completed` links to the workspace import history. Loose uploads use foreground toasts.

The originating transaction queues delivery in `jobs` with identifiers instead of copied comment bodies or addresses. The worker checks current access and delivery preferences. Each recipient has an independent retry budget. The job ID deduplicates inbox rows and serves as the Resend idempotency key. With SMTP or Cloudflare Email, a retry can deliver a second message if the worker stops after sending and before recording success. Sign-in codes send synchronously.

## Product rules

- Long-running work should expose durable status instead of relying on a foreground request.
- User-visible async results should have a clear owner, workspace scope, status, timestamps, and failure reason when available.
- Notifications should report meaningful state changes, not every internal retry or transient worker event.
- Background jobs must be idempotent enough to tolerate stale-lock reclaim and retry after partial failure.

## Related TODOs

Open async work is tracked in [TODO](../../TODO.md) under imports, exports, notifications, and DevOps.
