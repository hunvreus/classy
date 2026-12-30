# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed

- Signed-in home and note links load the profile and destination together. New notes can open for editing as soon as creation finishes.

### Fixed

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
