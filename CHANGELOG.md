# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.1.13] - 2027-01-01

Upgrading from v0.1.12 requires no database migration.

### Added

- Type `[^` in Visual or Markdown to find a footnote by label or text and cite it again.

### Changed

- **Footnote** inserts a reference and moves the caret to a new definition at the end of the note. You can edit the text alongside other writers. Existing labels and definitions stay in place.
- In Visual, hover over a raised number to preview the footnote or click it to jump to the text. Each definition has a plain number and **↩** returns to the reference you followed.
- The Footnote command uses a footnote icon. In Markdown, labels are blue and punctuation is muted.

### Fixed

- In Visual, footnote numbers stay with the preceding word and closing punctuation. The return arrow stays with the end of the footnote on narrow screens.
- A citation immediately after a wiki embed such as `![[map.png]][^a]` now links to its footnote.
- Text typed at the end of a shared note stays above a footnote added at the same time. Undo keeps definitions another writer has filled in or cited.
- Typing after inserting or reusing a footnote undoes separately. In Visual, deleting or replacing the definition text preserves its label, and Enter starts a separate paragraph.
- You can insert a footnote immediately after inline code. An unfinished label no longer hides the next reference.
- Typing a footnote label before an existing `]` keeps the label editable. If a collaborator removes the selected footnote, Enter no longer inserts a different one.
- New footnotes skip labels used by unresolved references. Examples in code and escaped markers leave those labels available.
- Removing the last reference keeps the definition available for reuse. If two definitions share a label, Classy shows their Markdown until you resolve the conflict.
- If an unclosed block would hide a new definition, Classy closes the menu, keeps your text and explains the problem.
- The Insert menu stays open when a collaborator edits a paragraph above it.
- A collaborator editing above the visible part of a note with Windows line endings can no longer interrupt navigation to a footnote.
- Moving past a standalone image with the arrow keys preserves it at either end of a note. Typing, pasting or pressing Enter creates a separate line.
- Double-clicking a word or triple-clicking a table cell keeps its separators intact. Up and Down follow lines within a cell. Pasting a grid with a blank first cell leaves the caret in that cell.
- Formatting a paragraph between literal dollar signs and an equation leaves both blocks intact. Deleting text inside nested formatting preserves the surrounding Markdown.
- Unwrapping a quoted code block preserves its quote level. Inline math is unavailable inside code. Shift+Tab can reach Properties from a first-line list.
- Clicking outside an inline formula or math block saves valid edits and leaves the caret where you clicked. Invalid formulas stay open with an error.
- Formula drafts survive mode switches and reconnects to the same note. Typing a slash next to a math block or with bold or italic active keeps the formatting intact.
- A missing offline attachment or a size rejection now opens a review where you can recover your text.
- The editor picks up changes to edit permission even when the lock stays the same. Opening a comment before its note finishes loading now scrolls to the comment when ready.
- Reopening a shared note releases the previous editor’s undo listeners. Other people’s edits no longer mark an idle cursor active.
- In local files, Refresh reloads missing and replaced images. Dropping an attachment while editing a property preserves both edits. Image toolbars stay hidden when no actions are available.
- Incomplete or escaped wikilinks and literal examples in code no longer open notes. Missing workspace links stay in Classy.

## [0.1.12] - 2026-12-31

**Before downgrading a server**, let [file and folder link repairs](docs/features/async.md) finish. Older versions cannot process pending `refs.file` or `refs.folder` jobs. This update requires no database migration.

### Added

- In Visual, right-click a cell and choose **Delete table**, or select the table with the keyboard and press Backspace or Delete.
- Agents can find the REST and MCP endpoints, setup guides and authentication metadata at `/.well-known/api-catalog`.

### Changed

- In Visual, select text for **Inline math** or type `/math` for a full-width **Math block**. Hover over a formula to highlight it like code and click to edit its LaTeX with a live preview. Markdown always shows the code background and dimmed delimiters.
- Imports group notes by folder even when files are interleaved in the archive. The report keeps its original order.
- Typing and moving the cursor in long notes do less work, especially with many tables, footnotes or headings in the table of contents.
- HTML downloads and printouts include Properties and accessible wiki images.
- A small **+** on the left or top edge of a table lets you insert rows and columns at the highlighted divider. Tables now use the full text width with no extra gap below.
- Filenames in the breadcrumb now use the same color as folder names.
- Shared Classy links show the full app icon on the editor’s dark background.
- Signed-in home and note links load the profile and destination together. New notes can open for editing as soon as creation finishes.

### Fixed

- Invalid fields keep a red border and show a red ring only while focused. Formula errors now explain common LaTeX mistakes and distinguish them from rendering failures.
- Ghost buttons in popovers, dialogs and sheets now show the same hover highlight as menu items, including **Cancel** and the close icon.
- Equations line up at alignment markers, with distinct columns in matrices and cases. Inline math uses a single-line input. Long formulas scroll within the space available so the actions stay reachable on small screens.
- Type `$$` on an empty line to start a math block. Blank lines keep their shading in Markdown. In Visual, arrow keys select the whole equation. Moving past it or editing it skips the hidden fences of adjacent code blocks.
- On self-hosted Node servers, the browser keeps a draft until the server saves the matching text.
- Correcting an oversized or invalid Markdown file lets Drive sync it again. A rejected resolution keeps the conflict open for review.
- Interrupted renames and moves retry link repairs for files and folders, even if another entry takes the old path.
- Reopening a note after a large offline insertion preserves comment highlights on unchanged text.
- A note can reconnect even if the network returns before the first editor frame.
- Cutting a footnote reference keeps its definition. Footnote drafts survive edits by others and flag changes to the same definition.
- Unsent comments and replies survive dismissal while the workspace stays open. Hiding the comment button keeps its shortcut available.
- Turning off file previews shows a link for available images. Arrow keys at the start or end of a note leave a selected image intact when you type.
- Open file and language pickers follow unrelated edits. Enter continues lists after links, and editing Properties preserves a leading byte order mark.
- A fast device clock no longer hides a lock or move. If a note becomes read-only before the browser can save a draft, you can copy the Markdown or retry.
- In Visual, Left Arrow from below a table enters the last cell in one press. Typing there preserves the line break after the grid, including tables without outer pipes.
- Up and Down enter visible cells and move out of a selected table. Select All stays within the table until you deliberately select the whole note.
- Typing, including with an input method, or pressing Enter after one Backspace below a table keeps the table. You can delete a final table directly below Properties.
- Word and line navigation stay off hidden table borders. Removing a heading or list marker below a table keeps the text in its own paragraph.
- Typing, pasting or dropping text in a cell keeps columns intact. Dropping a file over a table places it above or below the grid.
- The table insertion button stays available after scrolling. A collaborator editing the final cell no longer pulls a caret below the table back inside.
- Row and column changes keep positions in untouched cells. Undo excludes remote edits even when the update has no origin label.
- Tab and Shift+Tab move between header cells even directly below Properties. Up and Down move through wrapped text before a divider.
- Undoing a row or column change, a grid paste, clearing selected cells or leaving a table with Cmd+Enter or Ctrl+Enter preserves your previous typing.
- A new workspace note takes focus once. Returning to it no longer moves the cursor to the end.
- Visual keeps tables intact when you type or paste immediately after them. Backspace below a table selects it before a second press removes it.
- Locking or unlocking a note keeps your place, preserves loaded images and leaves table widths and borders intact.
- External link and image previews work on Cloudflare Workers. Link cards display apostrophes and ampersands correctly.
- Returning to a recently edited note can reuse the live connection after a fresh permission check, avoiding a second save and reconnect.
- Inline images share a download with offline storage. Unchanged images can reopen without transferring the file again.

## [0.1.11] - 2026-12-29

### Changed

- Sign-in, onboarding and public notes load less JavaScript. New accounts go directly to onboarding and keep their original destination.
- Start editing while the workspace switcher and large sidebars finish loading. The formatting toolbar, properties table and pickers load on demand.
- The agent CLI download (`classy-cli-0.1.1.tgz`) shows how to use a reviewed base token when editing. Install the downloaded archive with `npm install --global ./classy-cli-0.1.1.tgz`.
- Full releases reuse the packages verified on the main branch. The macOS apps are signed and notarized before publication.

## [0.1.10] - 2026-12-29

**Before upgrading**, back up your data and [check the migration history](docs/development/migrations.md). Pre-release databases with a different history need a separate conversion. New installations start with a single `0000_initial.sql` migration. Restore the matching data and application version together if you need to roll back.

**For integrations**, replace retired team credentials with personal keys in **Settings → Connections**. API keys and MCP connections require a user owner. The [agent identity endpoint](docs/api/agent.md#get-apiagentme) no longer returns `kind`.

### Added

- Write Markdown together in real time. See other editors’ cursors, attach comments to text, mention teammates and review activity and version history.
- Switch between **Visual** and **Markdown**. Use slash commands, keyboard shortcuts and the formatting toolbar for tables, images, files, checklists, footnotes, callouts and math.
- Edit YAML properties above a note. Reorder fields, choose dates and browse workspace files. Preview complex values and edit them in Markdown.
- Link to notes, files or headings. Choose **Link to heading…** or type `[[#`, `[[Note#` or `[[##` to search the current note, another note or the whole workspace. Select **#** beside a heading to copy its address.
- Use **Search and commands** to navigate and run actions. **Toggle focus mode** hides both sidebars and restores their previous layout.
- Preview images, PDFs, audio and video. Open a file’s backlinks, check its details or download the original.
- Install the web app, reopen recently used notes offline and reconnect with unsent changes. Review conflicts before replacing newer content.
- Share a workspace, folder or note. Read public note links without signing in. Manage invitations, public links and access from workspace settings.
- Receive in-app and email notifications for invitations, comments and related activity. Choose delivery preferences by notification type.
- Import Markdown and Obsidian archives, drop files into the sidebar and export notes, folders or workspaces. Download the current note as Markdown or HTML, or print to PDF.
- Connect agents through the [REST API, MCP, TypeScript client and CLI](docs/api/agent.md). Manage API keys, authorized apps and synced devices in **Connections**.
- Open local Markdown files and folders without signing in using [Classy Editor](docs/development/desktop.md). Search, create, save and move notes on macOS, Windows and Linux.
- Sync folders with [Classy Drive](docs/development/drive.md) or the CLI. Choose on-demand access where supported or keep a local copy. Review rejected uploads and recover conflicting copies.
- Run Classy locally with `pnpm local`, deploy [Docker Compose](docs/development/deployment.md) or try the experimental [Cloudflare Worker](docs/development/worker.md). Custom Workers can use Cloudflare Email for sign-in codes, invitations and notifications.
- Build the standard server and CLIs separately from desktop previews with the [release workflow](docs/development/releases.md). The core is distributed under the MIT license.

### Changed

- The sign-in screen and first note open sooner. Switching notes loads the document and collaboration session in parallel. Cloudflare Workers load email templates only when sending mail.
- The Node server runs the API, collaboration and background jobs in one process with a single SQLite volume. Backups require a clean shutdown and cover the database and files together.
- Node and Cloudflare D1 share ordered migrations. Workers store file bytes in R2 and keep a durable journal for each active document.
- Cloudflare groups live permission reads across documents. Opening notes, saving edits and creating items take fewer database calls. Uploads and edits refresh affected links without rebuilding the entire workspace index.
- Large workspaces set up sidebar menus when you use them. Typing no longer reloads the workspace tree for everyone. Long version comparisons use bounded memory and can group a large rewrite into one changed range.
- The standard build keeps deployment-specific client and server extensions separate. The web app uses Vite and TanStack Router, with same-origin APIs served by Hono.
- The desktop apps default to `app.classy.md` and support saved servers. Google and GitHub sign-in use the system browser.
- File uploads and downloads go through authenticated app routes. Partial uploads report which files were skipped. Workspace limits apply to synced attachments too.
- Moving an attachment requires **Full access** to the source folder and at least **Can edit** at the destination. Workspace membership is required at the root.

### Removed

- Retired the separate Drive test servers and grants, the unused S3 adapter, keyboard sounds and bundled sound packs.
- Removed the unverified OpenAPI specification and private route catalog. Use the [supported API reference](docs/api/agent.md).

### Fixed

- The Node server on Windows now saves Drive checkpoints without reporting a storage error after writing the file.
- Sign-in emails on Cloudflare Workers now use Classy’s original email template with the current logo.
- Note renames recover interrupted link updates, including when a different note takes the old title.
- Large edits keep their full text while history previews fit the database row limit. The Worker derives the browser WebSocket endpoint from the app origin.

- Edits already shared with collaborators survive revocation of the author’s access before the next checkpoint. Idle editors stay connected, and leaving a note completes the WebSocket close handshake.
- Concurrent creates, moves, renames and uploads respect the shared namespace for notes and folders. Retried imports preserve intervening edits and flag links that need review.
- Link editing shows the full heading destination, preserves custom labels and distinguishes notes with identical names in different folders. Missing and unavailable previews stay in place.
- Property pickers close when focus changes. Escape restores the saved path, keyboard shortcuts work from fields, and conflicting edits can be reviewed before switching modes.
- Visual mode checks for surviving footnote references beyond the initial viewport before removing a definition. Table editing, spreadsheet pastes and keyboard navigation preserve surrounding Markdown.
- Workspace links and backlinks keep navigation inside the app. Temporary loading failures offer a retry. Returning from Trash or a renamed workspace uses the current location.
- Sync retries recover from lost responses and interrupted transfers without duplicating revisions. Pending local changes survive restarts and sign-out checks.

### Security

- Directory changes, uploads and agent writes recheck access at commit. Workspace administrators can block connections and revoke a departing member’s access.
- Guests no longer see private parent folders in Trash. Cached attachments are removed when access is denied or a file is missing. Account changes clear stale upload notifications.
- Tightened verified-email checks, invitation claims, cookie origins, document locks, sync grants, import limits and background job authorization.
- Updated the PDF renderer, bundled SQLite and HTML parser. Server, container and restore tooling use Node.js 22.24.0.
