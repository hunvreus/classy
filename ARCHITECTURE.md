# Architecture

Vite builds the Classy web client. Hono serves the same-origin HTTP API and production assets. For local SQLite development Vite proxies API and collaboration traffic to a watched Node child. The proxy waits for the child to listen after each successful rebuild. Production navigation reads the current HTML entry point with caching disabled so rebuilt bundles can change filenames.

## Stack

- UI/routing: React, TanStack Router and TanStack Query
- Auth: Better Auth
- DB: Drizzle with SQLite on Node and D1 on Cloudflare
- UI kit: shadcn/ui

## Sign-in methods

The server advertises the same methods it registers with Better Auth. The runtime mail adapter checks whether it has a sender and the selected provider's credentials or binding. Node supports Resend and SMTP. Workers support Resend and an optional Cloudflare Email binding. Sign-in codes and [queued email](docs/features/async.md) use the same adapter. Delivery failures never switch providers.

## Single-node runtime

The loopback launcher shares the SQLite server’s authentication and email services. It reads only OAuth, Resend and SMTP settings from the shell and project env files. The local build disables subsequent dotenv loads to keep deployment settings isolated. It creates a persistent private session secret and stores local data under `.data/local`.

The [Node server](docs/development/sqlite.md) locks one volume, initializes SQLite and starts HTTP, WebSockets and background jobs in one process. Job claims run atomically. The directory, document state and file bytes share a backup boundary. Route upgrades through the same public origin as HTTP.

## Source boundaries

| Directory | Responsibility |
| --- | --- |
| `apps/web/src` | Routes, feature UI, shared components and client helpers. See [UI](#ui). |
| `packages/server/src` | HTTP handlers, permissions, services and background jobs |
| `packages/server/db` | Drizzle schemas, migrations and database operations |
| `apps/server/src`, `apps/worker` | Node and Cloudflare runtimes |
| `apps/desktop`, `crates/sync` | Native clients, sync engine and filesystem integrations |
| `packages/contracts`, `packages/agent`, `apps/cli` | Shared contracts, the agent SDK, MCP tools and the agent CLI |

New Node and D1 directories start with `packages/server/db/migrations/0000_initial.sql`. It includes FTS5, Drive receipts and journal triggers alongside the Drizzle tables. Node verifies applied migrations by filename and checksum. A new core migration may sort before an installed extension migration. Table rebuilds run with foreign key enforcement suspended on the migration connection, with a foreign key check before commit. A failed check rolls back the migration. The desktop platform implementations live under `apps/desktop/{macos,windows,linux,tauri}`. Editor and standalone Mac Drive share the React server selector in `apps/desktop/hosts`. The API client in `apps/cli` has an independent npm version and no Drive dependencies.

## Deployment extensions

Core ships empty client and server objects. For a custom Node build, set `CLASSY_DEPLOYMENT` to a trusted source directory with `client.tsx` and `server.ts` before running `pnpm build`. Vite substitutes the client entry and scans the web source and selected extension for Tailwind classes. This keeps builds independent of Git ignore rules. The Node bundler substitutes only the server entry. For a custom Worker, pair the Vite substitution with a Wrangler server alias in an isolated build. Never publish assets from a custom build with a different server build.

Route registration runs on both platforms. Node calls the extension's `start` hook once after startup. The Worker awaits its `scheduled` hook alongside the job drain.

Extensions may add account and workspace settings and one optional onboarding field. Only validated landing fields follow automatic redirects through login and onboarding. Server extensions register routes behind the shared origin and cache middleware and must authenticate and authorize each handler. Capacity, creation, deletion and history hooks run in the service layer. The default build has no extension routes, policy data or external policy calls.

Keep extension source, migrations, dependencies and build artifacts in a separate checkout. Read capacity in the transaction that admits a workspace, member, connection or file. On D1, perform reads before staging writes.

## Cloudflare runtime

SQLite and D1 record a workspace sequence for each note, file and folder mutation in the same transaction as the directory change. Entries store stable IDs, names and parent IDs, so a folder move changes one path segment for all descendants. Permanent deletion removes the old names and leaves a purge record. Each workspace keeps the last 4,096 sequence numbers plus the latest revision for every older surviving entry, including trash. A full manifest makes it safe to expire older purge records. The retention trigger checks the sequence leaving the window and any previous head for the entry being written. The sequence is independent of each document room’s content revisions. The sync manifest reads note sequences before loading authorized entries, so a concurrent edit can cause an extra fetch but cannot mark unseen bytes as current. No historical paths are returned to sync devices.

The Worker deployment helper generates a private target per checkout. It uses the local Wrangler template, pins the remote D1 ID after provisioning, and supplies the custom domain and secrets only to the deployment target. Local development uses separate bindings and credentials.

Link and image previews validate public addresses before each request, including each redirect. Node connects to a validated IP and supplies the original hostname for TLS. Workers use the hostname because their HTTP client delegates to Fetch, which handles DNS and TLS and enforces outbound address restrictions.

The [Worker build](docs/development/worker.md) uses one shared D1 directory, R2 for bytes and one Durable Object per active document. Its SQLite log records authorized Yjs updates before broadcast and retains them until a checkpoint. Separate topics deliver workspace and user events. Cron invokes the same job processor and checks ownership before marking a lease complete.

D1 transaction callbacks read committed data and stage writes in a conditional batch. The adapter checks the outer SQL command after common table expressions. A read cannot depend on a table already written in the batch. Compute dependent writes from the reads or express the dependency in SQL.

Before applying the writes, D1 reruns the transaction's reads and compares the results, including absent rows. A mismatch trips the named constraint on the always-empty `transaction_checks` table. D1 rolls back the batch and the adapter retries the callback. Standalone writes run directly. No write updates a shared transaction counter.

For large reads, `transactionAt` replaces result comparisons with a query covering the inputs to the operation. `transactionWithSnapshot` can load the revision and the data it describes in a single read. A checkpoint validates the note, Yjs state, version history and pending edits. A title change or possible link in either body also requires the workspace structure revision. A plain edit to an unchanged title only needs the note's own journal revision. Indexing checks affected entries and, for background work, the job lease. The existing `workspace_changes` journal still supplies sync revisions. Node uses SQLite’s writer lock. Both adapters run the same database behavior suite.

Notes and folders share a sibling namespace. Each write checks current access and selects or validates its name inside the transaction. Indexed probes return the first free candidate so D1 can validate the choice without replaying thousands of sibling names. Bulk planning and Unicode comparisons read sibling names in pages. A concurrent conflict triggers a new allocation.

## Agent selections

After an edit or anchored comment, the API publishes the resolved selection once. The active room collapses a completed range after 1.5 seconds using its current presence record. Node reuses the expiry timer and Workers reuse the document alarm. A later update supersedes the earlier selection without extending its original lifetime through a delayed API call.

## Keyboard shortcuts

The workspace and CodeMirror keymaps share bindings and labels in `lib/editor/shortcuts.ts`. Workspace commands handle Help and sidebar shortcuts during capture. Search runs during bubbling so CodeMirror can consume the same binding for an editable selection.

## Editor coordinates

Both editor modes keep reference definitions and footnotes indexed by the current syntax tree, including definitions outside the viewport. A state field supplies replacements spanning line breaks before CodeMirror computes the viewport. An opening divider only switches to the YAML parser for a closed properties block. HTML previews reconstruct allowed formatting elements from parser events without copying attributes or creating resource elements. The editor never mounts user HTML directly.

The Markdown parser pairs standalone `$$` fences across blank lines. A change to a closing fence can invalidate an earlier paragraph within the expression limit. Code and math share fence completion and source line shading. In Visual, standalone equations use the same keyboard selection as dividers. Moving past a formula at the end of a note creates a text line only when the user types.

Visual mode loads KaTeX and its stylesheet on demand. KaTeX lays out equations in HTML with bundled fonts and includes MathML for assistive technology. Trusted commands are disabled. The shared popover anchors to the formula. Opening or closing it keeps the same widget and typeset content in place. A local draft only updates the rendering when the expression changes. CodeMirror maps the draft anchor through unrelated edits. Confirming a draft checks edit access, the original formula and the resulting Markdown boundaries before sending one edit to the shared document.

The Markdown parser can reuse a complete syntax tree when one edit stays within an isolated single-line paragraph or an enclosed table row. It parses the changed text with the same grammar, checks the resulting block and delimiters and replaces only the affected ancestors. Ambiguous boundaries, partial parses, Properties, multiline changes and edits to several ranges use the normal parser. A shared revision identifies unchanged headings, line numbers, link destinations and table structure. Offset-bearing indexes belong to the exact tree. Visual decorations can move with a change only if both versions of the edited block lack the syntax they render.

Table commands and rendering share one cell model derived from Lezer delimiters. The parser caches rows by syntax node and rebases their offsets when preceding text moves. Only header rules need decorations before layout. The view draws individual rows, cells and selection edges within the viewport.

CodeMirror owns the selection. Each selected cell in a rectangle has a range that excludes its padding and delimiters. The table state field records the current Select All step, the caret to restore after a pending deletion, or a caret outside the table. A final cell without a closing pipe shares its end offset with the table. When a peer extends that cell, an outside caret follows its end.

The Visual table keymap dispatches by selection. Structural commands change only the affected spans so anchors in untouched cells survive. The input filter protects delimiters and paragraph breaks. It uses the destination of each paste or drop to decide how to escape text. A separate selection filter runs after Properties and fenced code have skipped hidden lines. It normalizes the destination without changing Markdown. Both rendering and navigation use the same line ends and list marker boundaries.

Footnote labels are stable Markdown identifiers. The reference index reserves every label, including unresolved citations. Only unique definitions are eligible for rendering or completion. First citation determines the visible number. Completion preserves the definition’s exact marker and checks its target before dispatch. A peer edit inside the query cancels completion. If the selected definition disappears, the user must choose another.

Insertion checks that the marker and appended definition resolve to each other before dispatching one CodeMirror transaction. The caret lands in the definition. Insertion, completion and jumps separate the following typing from the previous undo group in both local and shared files. Deleting a reference leaves the definition intact. Each editor tracks the last reference followed per label, maps it through changes and falls back to the first surviving reference on return.

Shared definitions live in the same Y.Text as the rest of the Markdown. The binding anchors a generated suffix after removing the slash query and before inserting the citation. Yjs 13 orders concurrent inserts at the same origin by ascending client ID. Ordinary edits use Yjs’s 32-bit client ID. The suffix uses a separate clock at that ID plus 2³² so concurrent prose stays above it. Both changes travel in one update. Presence keeps the original client ID. Recheck ordering and saved updates when upgrading Yjs.

Undo tracks the appended text by relative position. An empty, unused definition undoes with its citation. If another writer edits or cites it, undo keeps the definition and its line breaks. This check also applies when Yjs skips an edit that a peer already replaced.

Formula drafts live in the editor state. A reconnect to the same document maps their anchors through the changes since the previous binding and checks the new source before allowing a write. The navigation and close guards count these edits as unsaved until they are committed or discarded.

An editor tracks one open file or code language picker. An unrelated edit maps its target. Overlap, a detached anchor or losing edit access invalidates the request. Unsent comments and replies live in memory in the current workspace, keyed by note and relative selection or thread. Leaving the editor clears the published cursor.

Properties project the leading YAML mapping into a CodeMirror block widget. The editor owns row identity, the original values, unfinished inputs and pending conflict decisions in `property-session.ts`. Widget remounts and reconfiguration retain this state for the same document. A temporary snapshot preserves unfinished input across access checks. Both live and locked sessions reconcile that input with the new header. A locked session can show or discard the edit without writing it to the note. Switching accounts discards that editor. Matching uses a mapped key separator, then a unique name for reordered rows. A transient invalid header preserves inputs. A pending decision requires an explicit resolution even if another edit restores the original value.

`PropertyTable` binds actions to the displayed header and draft request. Each saved row observes its own edit and the shared file revision. Typing into a field keeps unrelated rows mounted without resolving their files again. New and saved rows use the same controls and edit lifecycle in `use-property-edit.ts`. The row validates the name, decides when a conversion can be committed and routes accepted input to create or update. A control manages its own picker or keyboard gestures. `property-focus.ts` resolves the same editable field for keyboard entry, type changes and interrupted commits.

`property-commands.ts` checks the live header and translates actions into transactions using `property-edits.ts`. Only a committed edit changes Markdown, Y.Text and undo history. Keeping a value after a rename uses the current name and list syntax. Restoring a deleted row requires a valid editable header and a free name. Mode switches and local saves commit valid inputs first, including focus in a picker portal owned by this editor. Unfinished property inputs count as unsaved work even before they change the Markdown. Route navigation waits for a decision when a workspace note has unfinished fields or edits the journal could not store. Uploads can continue across routes. Both uploads and unsaved edits participate in the browser and desktop close warning. Visual search and selection exclude the header. If its closing fence ends the document, the first body edit adds the separating line break in the same undo step.

Unsupported values have read-only YAML previews. Explicit text quoting and device-local hints preserve ambiguous types without adding schema metadata. Hints are document-scoped and yield to incompatible values. The active document supplies file resolution and selection. Desktop availability checks use the same grants as opening the reference. Image bytes load on preview. Remote navigation requires an explicit open action.

In collaborative editors the keyboard shortcuts and browser history events share the same Yjs undo manager. The binding disposes its own manager on detach and leaves a supplied manager with its caller. Remote updates stay out of local undo history even when they have no origin label. Remote changes only refresh local cursor activity when the relative selection changes. The sync plugin separates typing from formatting, completion, drops, structural table edits, grid pastes and clearing selected cells.

CodeMirror, Y.Text and comment anchors use the same UTF-16 positions. Splitting only on LF retains the carriage return in every CRLF pair. The editor hides those carriage returns, groups each pair for cursor movement and adapts new local line breaks to the surrounding text. Remote changes and collaborative undo already carry the original characters. Frontmatter remains part of the shared document. When a UTF-8 byte order mark precedes the opening fence, the Properties range starts after it.

The pnpm patch for `@codemirror/view` maps `MatchDecorator` ranges when edits occur outside the viewport. Otherwise a decoration for a carriage return can land on a line break and interrupt the editor. Remove the patch once an upstream version passes the long CRLF footnote case in `scripts/test/drive-browser.mjs` without it.

## Account setup

The sign-in redirect reads `user.config.onboarding.completedAt` from the cached profile. Keep the workspace hidden until the redirect completes. Saving the profile updates the cache and returns the user to the original destination.

Onboarding completion is independent of optional deployment preferences. The client saves any configured preference before marking setup complete. Normalizing user preferences preserves stored communication choices.

## Desktop authentication

The Tauri Editor has two webviews. The trusted `controls` view loads the packaged React editor, startup and recovery screens, About dialog, server picker and file sync settings from the app. A separate `editor` view loads authentication and the connected workspace from the selected Classy server. Only the bundled view has file, server list and device management commands. The remote bridge validates the main frame’s origin, webview label and per-view ticket. It can ask the host to switch views, show a trusted dialog or return a coarse sync status for the current user and workspace.

The native window waits for the local theme before appearing. The last workspace type and local preferences stay on the device. Opening a local document or starting in Local files bypasses the server. On a connected launch, the bundled and connected views render the same sign-in controls. The controls reserve space while connecting, on failure and before the server name arrives. Local files and the server picker work immediately. The server supplies only the availability of email, Google and GitHub. The client owns the terms and privacy links and shows them on desktop and at `https://app.classy.md`. The bridge waits for content in the application root before showing the connected view. The form waits up to 250 ms for a saved server name before showing the address alone. A late name can still appear. A document without a root fails at DOM readiness. Each launch or retry has its own eight-second fallback. The shared toaster shows progress after 500 ms. Failures appear immediately and offer Retry. A retry returns the same toast to its loading state immediately. Success or leaving sign-in dismisses it silently. The server button stays centered at the bottom and sizes to its label. Narrow windows reserve space for notifications between the form and the button. Server response details stay out of the sign-in UI. Late readiness and theme changes must leave local editing in focus. Trusted dialogs overlay the workspace. Selecting another server closes the previous remote view and invalidates pending uploads. Active and paused sync connections must be disconnected before switching servers.

Editor and standalone Mac Drive save optional display names separately on each device, keyed by the normalized server origin. The built-in name **Classy Cloud** belongs to `https://app.classy.md`. Authentication, storage, uploads and sync always use the origin. A connected webview can read only its own name. Renaming never navigates or alters a grant.

The native session client selects one Classy session cookie for the exact host and root path. Secure cookies require HTTPS. On macOS it filters cookies itself for IP addresses because WebKit's URL lookup misses these hosts. The session authorizes workspace lookup, upload destinations, device pairing and revocation. Disk operations work without a session.

Google and GitHub open in the default browser. The React app keeps the verifier and sends its SHA-256 challenge. Better Auth preserves the challenge and the allowlisted client across the provider callback. The server redirects to a public `/auth/desktop` page on the same origin. Its URL fragment carries the client, challenge and a one-use code or failure. The page removes the fragment from browser history before opening `app.classy.editor://sign-in` or `app.classy.drive://sign-in`. This replaces the provider’s loading screen and leaves a manual link if the browser blocks the launch. Only the current attempt can redeem the code, within 60 seconds. An attempt expires after two minutes. Cancelling clears the pending challenge without closing the browser. The server sets the webview session cookie and refuses to replace a different signed-in account. The Editor recreates the view after an explicit sign-out to clear its history and carry over the theme. Login redirects retain their original destination.

## Local desktop files

Editor registers as an alternate Markdown handler. The OS forwards requests to the running instance or queues them during startup. The bundled workspace accepts picker, drop and Open With selections. Rust persists a device-wide list of shortcuts in `local/roots.json` under the app configuration directory. The editor uses opaque IDs for files in those roots. Restoring or descending into a root verifies identities and restricts traversal through links and reparse points. Legacy server-specific grants do not become device-wide shortcuts automatically.

The bundled and connected views share sidebar navigation, the user menu and the Preferences form. The desktop server button uses the selected origin even when no account is connected. Local files disables controls that need workspace data. Only the connected view loads notifications, reads sharing preferences and signs out. The avatar and Notifications item reflect one query. Only opening the inbox starts the automatic read timer. A sign-out request from Local files first goes through the local unsaved-changes check, then the connected view checks pending workspace changes. The Mac app menu and sidebar use the same packaged server picker. The desktop About dialog uses app metadata and works offline. Packaged external links are limited to the Classy help and policy destinations.

Local filename search walks the selected folders through the same native directory listing as the sidebar. Listings contain only names, item kinds and opaque references. For a filename tooltip or **Copy path**, the bundled view can request one full path by ID. Rust revalidates the entry before returning the path. The connected view has no access to this command. The bundled view submits batches of up to 12 opaque IDs to Rust for case-insensitive substring matching in saved Markdown and plain text files up to 2 MiB. Rust rechecks each path, returns only matching IDs and a partial-result flag, and never sends queries or bytes to a server. Cancelling stops subsequent batches and folder reads. Selecting a match expands its ancestors.

A native rename or move requires an OS-selected destination and preserves the extension. Exclusive filesystem moves protect other files. The catalog carries the opened version forward, updates shortcuts and retains file-specific image grants only for same-folder renames. The open editor keeps its buffer and undo history.

Direct document downloads use the current CodeMirror snapshot. The browser generates Markdown or sanitized HTML. HTML and print share a full-document renderer. Property names and values use text nodes. Markdown and wiki images share the editor’s file resolver and a per-render download cache. Desktop writes require a native Save dialog. Workspace ZIP exports continue to run as server jobs for attachment bundles and collections.

`DocumentView` owns the header, scroll border, mode shortcut and details sidebar for workspace and local documents. Each source supplies its actions and available tabs. The details toggle always follows a separator at the end of the header. **Updated** opens Activity when available and File details otherwise.

`DocumentEditor` owns CodeMirror initialization, tools, access, scroll tracking and teardown for both sources. A source supplies the initial document and any extensions it needs. Workspace snapshots stay read-only until a writable Yjs binding is attached and permissions allow editing. The live state replaces the snapshot in the same view, retaining the selection without recording an edit. Only the workspace supplies collaboration, comments, uploads and server-backed suggestions. A local open starts a new edit history. Changing mode, applying preferences or saving under a new path keeps that history intact.

An optimistic edit can update the displayed time. Only server timestamps determine which lock, permissions and folder metadata are newer.

Toggling a workspace note’s lock keeps the view and its image cache mounted. The editor becomes read-only and detaches the old Yjs binding before requesting fresh access. It applies any intervening text changes before attaching the new binding so they cannot be sent back as local edits. A new visit or network recovery still revalidates file access.

The native file bridge returns filesystem dates from the same file handle used to read or persist the document. Listings and local shortcuts contain no dates. The bundled client converts epoch milliseconds to the ISO timestamps used by the shared header and file details. Missing timestamps stay absent. Unsaved edits and failed writes leave the last disk dates intact. On macOS and Windows, replacement writes try to preserve the original creation date.

A new local note has no file ID, shortcut or path. The editor derives a suggested Markdown filename from the text being saved using workspace title rules. It can also suggest a parent ID from an opened folder. Rust validates both before showing the native picker. The picker determines the destination. The selected file becomes a child of an existing open folder or a new standalone shortcut. Only a successful write establishes the saved version. Creating a subfolder requires an existing folder ID and a single valid child name. An edited draft must be saved or explicitly discarded before switching documents or closing. Canceling a save prevents the transition.

The bundled editor inserts Markdown paths relative to a saved note. A native file selection or drop grants access to the exact target for that source note under its sidebar root. The catalog stores these pairs with the root and forgets them on removal. Markdown alone cannot extend access. Relative reads must match a grant, an opened file or a visible path in an opened folder. They use the same checked, bounded reads as direct previews and never update the version used for saving. Local image widgets own temporary blob URLs. Paste writes a unique sibling file without replacing existing files. A draft first completes Save, then inserts the reference as an unsaved edit. Undo changes the note only.

The packaged editor uses CodeMirror and temporary object URLs. When switching files, the current document stays mounted and read-only until the replacement is ready. A failed read preserves the draft. Its content security policy confines preview resources to the app and local data. Saving is explicit and checks the version read from disk before replacing a file. Removing a shortcut leaves the file on disk. A workspace copy requires an explicit destination, a matching server and account and the server's normal upload permissions. For a drop onto a connected workspace, only a one-use, user-confirmed upload exposes file bytes to the remote view. The connected view cannot read a local document or authorize its own uploads.

## Classy Drive

Each Editor connection binds one server, account, workspace and device grant. Setup from workspace settings connects the whole workspace. Existing narrower connections retain their scope. Signing out or using Local files leaves device credentials active. Pausing preserves credentials. Disconnecting revokes the grant. The host uses Keychain, Credential Manager or Secret Service and passes secrets to helper processes over stdin. Local folders use the bundled `classy-sync` watcher. With native support, new connections default to on-demand storage and can switch to full downloads without moving folders.

Editor supervises one Cloud Files process per connection on Windows and one FUSE mount per connection on Linux. The same helpers also serve standalone Drive. Their Editor mode accepts policy changes through the supervising pipe and exits on EOF. The standalone Windows tray, Linux systemd user service and Mac menu bar app keep their own credentials and lifecycle.

Finder uses replicated File Provider, Explorer uses Cloud Files, and Linux uses FUSE. The Rust engine lists authorized metadata, checks versions at hydration, journals pending edits and reconciles writes with the server. On demand fetches file contents when opened. Available offline downloads the selection in advance using the same device identity. File operations vary by provider. See the [desktop](docs/development/desktop.md), [Windows](docs/development/windows.md) and [Linux](docs/development/drive.md#standalone-cli) guides.

Signed Mac Editor builds register one Finder domain named **Classy**. The app group holds an atomic index of workspace mounts. Each mount has its own Keychain entry, cache, download policy, pause state and status. The extension prefixes item IDs with the device ID, including each synthetic workspace root. A paused mount uses cached metadata and rejects transfers. If a listing fails, the extension preserves that workspace's last snapshot. Removing a mount waits for pending Finder changes in its subtree. The last removal uses Finder's dirty-data recovery. Quitting the host leaves Finder registered. Existing standalone and legacy single-device domains keep their original lifecycle.

Drive and the CLI share the Rust watcher. Local folders coalesce visible filesystem changes for 150 ms (up to two seconds per burst) and ignore internal state. Native providers handle local writes through OS callbacks. The menu bar and tray keep a signal helper alive over a credential pipe. Startup, reconnection and remote hints trigger normal reconciliation. The safety interval is 15 minutes while connected and 30 seconds without a socket. TCP connects and handshake I/O have 10-second timeouts. Reconnect attempts use exponential backoff with jitter. Native watchers verify rejected upgrades with `GET /api/sync/tree?check=access`, which checks the grant and returns 204 without building a manifest. Revoked or invalid device credentials return 401. A workspace policy denial returns 403, which preserves the credential for a later retry. After a transient error a local watcher retries after one second, doubling the delay up to 30 seconds. A successful pass resets this backoff. Review-only failures use the safety interval. A one-shot sync exits with status 65 for these failures so the Mac host can distinguish them from transient errors. Local discovery still scans the folder. On Unix, a successful pass can skip reading a file again only if the manifest entry and the identities, sizes and change and modification times of both the file and its journal or receipt match. Installs, pending writes and recovery actions require verification. The disposable index is scoped to the endpoint and credential.

Windows uses one long-lived helper per provider thread, with line-delimited JSON over private pipes. A failed listing with HTTP 401, 403 or 404 ends the connection. A missing individual file does not revoke the device. Native listings reuse an intact snapshot on 204 after checking its generation. Linux can reuse the catalog for a matching cursor while still retrying dirty files and unfinished pins.

Node and the hibernating Worker Topic send only a `sync` hint after checking device access and the scoped head. No file data or bearer tokens persist in socket attachments. The authorized HTTP tree remains authoritative. The Drive journal trigger stamps affected folder ancestors on both sides of a move before journal cleanup and keeps the latest structural revision for each subtree. When its structure is unchanged, Drive can use current ancestry to exclude unrelated journal entries, even after a purge elsewhere. Node and Worker topics coalesce entry events for 100 ms, serialize batches and validate up to 200 distinct devices per SQL query. Revocation triggers revalidation. A trashed root returns 409 on reads. Its watch retains a sentinel cursor so restoration can wake the client. Linux defers clean file metadata changes until the last handle closes and preserves pending local edits. The cursor binds the durable revision to the grant and workspace configuration. `GET /api/sync/tree?since=…` returns 204 when current, a delta with the matching base for up to 512 distinct created or edited entries within the 4096-revision window, or a snapshot on gaps, structural changes, missing entries or grant changes. Clients merge only against a matching cached base and retain normal per-file conflict checks. Live note edits enter the journal when materialized. Native hydration must match the listed durable bytes and revision, even when live text is newer. A local generation check rejects stale listing responses after concurrent cache changes. Writes invalidate the listing digest but retain the previous server cursor for delta replay.

Per-note SQLite journals are keyed by server ID. A folder replica validates Markdown before journaling an edit. It retries the exact operation after an uncertain response, even if the user saved again or undid the change. A definitive input rejection releases that operation and preserves the local file and any open conflict. The next pass reads the corrected text. If the accepted revision contains an unseen merge, Drive retires the operation and asks the user to compare both copies. The decision is bound to the reviewed revision. Both paths of an interrupted rename stay reserved during recovery so automatic publication cannot upload the old path as a new note.

Attachment receipts record the revision, SHA-256 hash and any pending upload. Native providers journal the submitted hash and version before sending a write. The OS retains the dirty bytes. After a lost response, a later save can build on an advanced revision only if an authorized read verifies the submitted bytes. Otherwise the client keeps the local edit for review.

Publication checks account status and the device grant inside the same transaction. A create preflight can recover the original file ID, revision and size only for the same device, operation, parent, name and unchanged storage key. Before replacing a newly created attachment, native providers persist that binding and the verified base together. A retry still addresses the same file after a replacement changes its storage key. Revocation clears the cached bindings.

Linux holds the pending file lock across upload and takes the namespace lock only to promote the receipt. Refresh fetches outside that lock and checks the local publication generation before committing a manifest. Directory pages reuse sorted rows until the directory changes. The mount and private cache must be disjoint after resolving aliases. Native listings compare projected rows by ID so only changed rows are written. Optional publication discovers untracked Markdown only after a successful pass and uses the existing publication receipt protocol. Missing files and ambiguous moves still require review.

## Browser and folder recovery

The browser caches static assets separately from account data. The first editor paint, a three-second timeout or page departure triggers service worker registration, whichever comes first. Installation caches the app, including syntax grammars for unopened languages and the WOFF2 math fonts. Legacy copies of the same fonts stay out of the offline cache. Opening a signed-in note saves a token-free collaboration snapshot and recent text. The account cache keeps the 20 most recently opened notes plus pending drafts and limits cached attachments to 64 MiB. Account changes invalidate outstanding cache writes. A revoked session drops cached server data while retaining local drafts for that account.

In `lib/offline`, `storage.ts` owns account keys and serializes cache index updates. Network reads happen outside the index lock. `cache.ts` manages recent notes and `media.ts` tracks which notes reference each asset. A 403 or 404 evicts the asset even before the service worker takes control. A transient network failure leaves the cached copy available.

Inline raster images and offline storage share one download per file version during a note visit. Returning online rechecks file access. An image stored under an immutable revision key has a private ETag scoped to the account, object and metadata. A matching validator lets the server return 304 without reading the object. Offline requests omit the validator so the service worker can serve the cached image. SVG keeps its native browser loading and sandbox policy.

The offline journal records the original Markdown base, the latest local text and unconfirmed Yjs updates. A live tab may advance its own copy as remote edits arrive. A passive tab cannot overwrite a pending copy. With Web Locks, the active writer holds its own lock through network loss until the transport is destroyed. A different tab can recover the draft only after that lock releases. Recovery checks the account and write permission, then uses the collaboration snapshot to distinguish missing updates from accepted edits later undone by a peer. Incompatible snapshots fall back to a three-way text merge. Overlaps require explicit review in the active editor. When applying a known replacement, large edits preserve the unchanged prefix and suffix and use a bounded word diff to keep anchors between changes. Automatic merging still requires a bounded character diff.

If a permission check interrupts a write that local storage refused, the editor keeps a read-only copy available for copying. Retry saves the entire current text against the existing base because an individual update may be missing. It respects account and writer ownership and rechecks access before reconnecting.

Before sending an offline publication, the journal records the operation ID, base revision and exact submitted text. A lost reply retries that request. Subsequent edits are relative to the local copy before merging remote changes. Only a matching draft and operation can be cleared by an acknowledgment. A browser reading the sync head on Node first waits for the active writer to checkpoint. An edit arriving during that save leaves the draft in place. The Worker already logs accepted updates before broadcasting. Collaboration reads still use the live document. Attachments keep their local IDs and upload reservations until publication succeeds.

Standalone uploads have no replay guarantee. The queue marks each request before sending it under the account's upload lock. An uncertain result requires an explicit retry. Retry and discard reacquire that lock, check the current account and read the queued entry again.

The Mac local-copy helper keeps the device credential in Keychain and passes it to the Rust helper through stdin. The selected tree is scoped by workspace and optional root folder ID. Each note has a local SQLite journal for its base, pending operation, installation and conflicts. A selected local Markdown publication writes its request to disk before sending it. The directory transaction binds the device and operation ID to a request hash and note ID alongside the initial version. Retries check current access and adopt only the acknowledged bytes as the base for later local edits. A missing local path cannot delete remote content. Attachment receipts bind a local SHA-256 hash and path to a directory revision. Uploads stage immutable bytes, validate the content and recheck the device grant and revision before changing the storage key. Downloads preserve displaced bytes and require review for divergent changes. See [desktop recovery](docs/development/desktop.md).

## Public note rendering

A signed-out note navigation checks the exact workspace handle and note ID. One database query reads content and the strongest explicit public grant on the active note or its active ancestor chain. Suspended workspaces, broken ancestry and deleted entries return no result. The anonymous response contains only a title, access level and sanitized HTML. It disables caching and excludes embedded images. Signed-in readers continue through normal workspace authorization.

## Core model

- `workspaces`: top-level namespace and collaboration boundary. A workspace owns its public handle, members, folders, notes, files, and config.
- `folders`: tree nodes inside a workspace.
- `notes`: current materialized Markdown state and metadata.
- `files`: first-class workspace tree entries for uploaded/imported assets and documents.
- `refs`: parsed outbound references from notes to notes, files, external URLs, or unresolved local paths.
- `note_versions`: user-facing snapshots for history, compare, and revert.
- `note_version_attributions`: collapsed per-version attribution payloads that map final diff hunks to users or agents when available.

Workspace content is visible to workspace members by default. Resource sharing is an exception layer used for explicit folder/note grants and public access. Future privacy controls should be modeled as restricted folders/notes inside the workspace, not as organizations or projects unless the product need becomes concrete.

## Files and references

Files are part of the workspace tree, not opaque API blobs. A file has stable DB identity and a logical path derived from its parent folder and name.

File moves require Full access at the source and permission to create entries at the destination. The file service checks access separately from the projection returned to the caller. Guests see only shared ancestors in paths and parent IDs, including in Trash and after restoration. Guest search uses visible note titles and folder paths. Workspace members can also search note contents. Both full-text and title fallback queries return note metadata only.

Note history applies the deployment's retention window before loading authors and attribution. The current version remains visible even outside that window. Unsnapshotted edits appear as the current version with their pending authors.

The history viewer and version attribution share a [line comparison](packages/contracts/line-changes.ts). It preserves deletion-first alignment of repeated lines while bounding the comparison to eight million cells. When an exact comparison exceeds the budget, history shows one changed range between the common prefix and suffix. Attribution marks the result incomplete and avoids assigning ambiguous edits. Snapshots retain the full Markdown.

Visual mode indexes visible file embeds alongside their CodeMirror decorations. Each entry records the inner Markdown used for alt text and the outer range used for selection, deletion and dragging. Both start positions resolve to the same entry when a link wraps the embed. The index is rebuilt with the decorations so document offsets stay current.

The sidebar viewer resolves file IDs from the current workspace entries. Expanded embeds share the viewer in a dialog so the note stays mounted. Both read the authenticated file content endpoint. PDF.js and its worker load from the local build. Inline PDF canvases render page one, while the viewer renders one page at a time. Disposing a widget or closing the viewer cancels pending renders.

Persisted note content uses standard relative Markdown paths:

```md
![Diagram](assets/diagram.png)
[Spec](../shared/spec.pdf)
```

Persisted note content must not use app/API URLs such as `/api/files/:id` or `/:workspaceHandle/files/...`. The web app resolves local file refs at render time using workspace context plus the source note folder.

Reference indexing runs on note persistence. Markdown links/images and wikilinks are parsed and outbound refs are rebuilt for that note:

- `note -> note`
- `note -> file`
- `note -> external`
- `note -> unresolved`

The inline wikilink menu and the toolbar share [link suggestions and actions](apps/web/src/lib/editor/link-suggestions.ts). Both resolve typed paths with the same folder and alias rules as navigation before ranking partial matches. The picker reuses the path index for the lifetime of a workspace target array. Publish a new array when targets change.

Heading suggestions, the table of contents and fragment navigation share the [Markdown heading parser](apps/web/src/lib/editor/headings.ts). The editor reads the open document directly. For a named note it caches the complete outline by note ID and update time for the lifetime of the editor. A workspace search uses a single request for up to 12 headings in other active notes the user can read. The editor merges these with the live outline and ranks exact text or slug matches before prefixes and substrings.

Note creation and content checkpoints write [derived outlines](packages/server/db/note-outlines.ts) in the same transaction as the Markdown. The first workspace heading search fills missing outlines for accessible notes in older directories. An empty outline records a note without headings. Heading fragments are separate from entry identity and aliases. Duplicate slugs receive numeric suffixes in document order. Renaming a heading can invalidate a link.

Reference kinds include `link`, `image`, and `embed`. Local references resolve from the source folder first, then the workspace root, with a basename fallback for bare links. A leading slash always selects the workspace root. The workspace setting (`absolute`, `relative` or `shortest`) controls formatting. External URLs are indexed but not rewritten. Unresolved refs are local-looking links that currently have no matching note/file.

When the source name and ordered link destinations and kinds are unchanged, a checkpoint updates only the offsets that moved. It matches occurrences by their previous position in the guarded source text, since a concurrent reindex can replace row IDs. For changed links, the active sibling indexes narrow the candidate set by basename across folders. The same path resolver handles these candidates and the full directory. Renames, Unicode basenames, directory paths and large batches use the full directory.

Rename and move operations collect affected notes through stable entry IDs and parent relationships. For each affected source, the index pairs the original target IDs with the new paths. The same pass disambiguates links that a new name would redirect. Saving a renamed source preserves IDs for unchanged destinations until this pass completes. The index then revisits unresolved links as targets become available. Rewrites verify the source text before applying replacements. Active collaboration rooms apply edits to the live Y.Text. Inactive notes patch the stored Yjs state to preserve anchors. Both paths use [the same checkpoint](packages/server/src/collab/checkpoint.ts) to commit the Markdown, Yjs state, reference index and history atomically. Conflict checks leave a changed or locked source intact and refresh its index. Folder moves and restores only check competing aliases of entries in that subtree. Cross-room work runs outside the source room’s serialized write.

Renaming or moving a note, file or folder queues link repair in the same transaction. Each entry has one job. A newer title retains any pending move so outbound paths are repaired too. Folder jobs expand the current subtree by ID. The first attempt runs after commit and outside the room writer. The scheduled runner recovers lost replies, unavailable rooms and expired leases. While a repair is pending, reindexing preserves incoming and outgoing destinations even if a different entry takes the old path. Idle rooms check user or agent access, source revision and job ownership at commit. Live rooms check access and job ownership before accepting the edit. On a definitive conflict the source text stays intact, its index follows that text and the conflict is recorded. Successful repairs remove their jobs.

File identity is independent of the visible path. Each new byte revision gets a fresh object key under its workspace and file ID. Uploads claim a reservation by state and modification time, write the bytes, then mark the row ready. After the claim, only the upload holding that key can mark the row ready or failed. A rename of a legacy path-based object copies it to an owned key before changing the row. Cleanup releases a key only after checking all remaining rows, including Trash. Node stores objects on the instance volume and Workers use R2.

Directory changes recheck the source entry and destination inside the transaction. Trash removes outgoing references and visits and marks incoming references unresolved in the same commit. Reference notifications follow commit. Locking and trashing checkpoint affected live notes before the directory transaction. Storage failure cancels the transition. The transaction rejects newly arrived descendants that missed the checkpoint. Moving or trashing a note or folder invalidates collaboration access. Worker folder invalidations target the intersection of affected notes and registered rooms. A room registers before authorizing its first socket and checkpoints before unregistering its last socket.

## API

HTTP handlers live under [`packages/server/src/http`](./packages/server/src/http). The browser route tree contains only UI routes. Navigation guards fetch a minimal user projection. Each protected API handler checks its own request headers.

- Workspace routes include `/:workspaceHandle`, `/:workspaceHandle/notes/:noteId` and `/:workspaceHandle/files/:fileId`.
- Use TanStack Router for in-app links so editor navigation guards run and the document stays mounted. Link to the file viewer for navigation and reserve file content URLs for previews and downloads.
- `/` resolves on the server to the signed-in user's latest valid visit, then falls back to the default workspace and first available note.
- `/:workspaceHandle` resolves on the server to the latest valid visit in that workspace, then falls back to the first available note.
- Workspace handles are navigation slugs. Navigation endpoints resolve handles to workspace context, then client data APIs use stable `workspaceId` route params for workspace-scoped resources.
- The client starts one account check while React downloads and shares it through the sign-in redirect. A request without a Classy session cookie skips OAuth initialization. A fresh Better Auth session joins the user row. Only an explicit null suspension date can replace the separate account check. A missing field or suspended account goes through the database check and session revocation path.
- For home and direct note links, `X-Classy-Start` requests an optional profile and destination with the session. The profile uses the account fields from the fresh session join. The server reads linked identities and resolves the destination in parallel after authentication. The router falls back to individual requests if either result is absent. The browser stores these results separately for offline use. Signed-out responses provide sign-in methods, clear the previous offline account and let public readers skip the workspace bundle.
- At `/`, an unfinished profile goes straight to onboarding with the resolved destination as its return URL. Focusing a sign-in control starts loading the authentication client. Browser and desktop sign-out use the same-origin Better Auth endpoint directly. Pending work requires confirmation, and only a successful response allows the app to discard the departing account’s local data.
- A default landing can supply a workspace ID and handle when the server has verified membership. A recent visit alone cannot seed the workspace cache. Guests must still resolve share access, and resource requests check their own permissions.
- `GET /api/user` returns only the current user/profile. Workspace membership and shared workspace access live behind `GET /api/workspaces`.
- `GET /api/workspaces/:workspaceId` returns workspace metadata and permissions.
- `GET /api/workspaces/:workspaceId/entries` returns the canonical sidebar/tree entries (`folders`, `notes`, `files`). Note entries are metadata only; selected note content is loaded separately through `GET /api/workspaces/:workspaceId/notes/:noteId`.
- Workspace metadata, entries, workspace list and selected note content have independent TanStack Query caches. After the session and workspace guards pass, opening an uncached note starts those requests and the collaboration request in parallel. The current workspace requires its own metadata and entries. The workspace switcher handles its list and retries independently. Large sidebars add rows in batches when opening a note. Sidebar hover and focus may preload the editor and note content. Only navigation starts an editing session.
- The editor consumes the opening session once, within three seconds of the request, for the same account, note and lock state. An invalidation, access recheck or draft publication requires a fresh session. The browser keeps tokens in memory and strips them from offline snapshots. The web client can request an opening session with `includeSession` on note creation. The transaction creates the first Yjs checkpoint with the note. The server checks access after commit and sends any credentials only to the requester. If the session is unavailable the client opens the committed note normally.
- `GET /api/events?workspaceId=:workspaceId` streams workspace events. Clients patch the entries cache for simple entry events and invalidate cache groups when the server cannot safely send a precise patch.
- Resource state changes use the resource endpoint: `PATCH` for mutable state (`locked`, `name`, `parentFolderId`, `trashed`) and `DELETE` for permanent deletion.
- The client records visits through the authenticated navigation API so the server can resolve redirects and recent items.
- `/api/*` is the HTTP API surface. App routes use session auth; documented agent/script routes use bearer auth where needed. Do not create a mirrored API for the same behavior unless Classy later needs a stable versioned public contract.
- Human sessions authorize account and admin handlers. Cookie writes require a same-origin request. Every API key and OAuth connection belongs to a user. For each request the server derives access from current memberships and direct shares, capped by the connection and workspace policies. The strongest applicable grant drives resource listings, note permissions and mutation checks. A note-only grant never exposes its parent. Search uses saved Markdown. Snapshots and writes use the live Yjs text when a room is open. A null workspace list is dynamic. The hosted MCP endpoint and local tools share tool definitions. Device tokens are scoped separately to sync replicas.
- Onboarding shows one profile confirmation card. **Done** saves the profile and any configured preference, then records `user.config.onboarding.completedAt` and returns to the requested location.
- Keep route handlers thin; put validation in Zod schemas and business logic in server services.

## Server

- DB schema: [`packages/server/db/app-schema.ts`](./packages/server/db/app-schema.ts)
- DB client: [`packages/server/db/index.ts`](./packages/server/db/index.ts)
- API helpers: [`packages/server/src/api.ts`](./packages/server/src/api.ts)
- Server code is organized by domain folder under [`packages/server/src`](./packages/server/src):
  - `workspace/*`: workspace shell, tree, notes, folders, trash, settings, visits, search, metadata, and permissions.
  - `comments/*`: note comment threads and messages.
  - `shares/*`: note/folder sharing and public access policy.
  - `invites/*`: workspace/resource invites and invite email rendering.
  - `collab/*`: WebSocket collaboration rooms, state, sessions, tokens, and invalidation.
  - `avatars/*`: generated/uploaded avatar behavior.
  - `profile/*`: current user profile behavior.
- Route handlers stay thin: parse/validate request shape, require session, call a domain service, return JSON.

## UI

Feature routes should stay thin. Product UI, app-level route components, and client-side feature logic live under [`apps/web/src/features`](./apps/web/src/features). Shared cross-feature UI lives in [`apps/web/src/components`](./apps/web/src/components). The workspace page reads and writes through `/api/*`; do not bypass the API with route-local DB calls.

Current feature folders:

- `settings/*` owns account settings, preferences and exports. `useSettingsNavigation` handles returning to the workspace and scrolling to a linked section.
- `settings/workspaces/*` scopes forms and confirmation dialogs to the selected workspace. Member management and workspace lifecycle actions own their respective mutations.
- `admin/*` separates account and workspace tables from the shared suspension flow.

App-level route components live under [`apps/web/src/features/app`](./apps/web/src/features/app), including root error and not-found surfaces.

Workspace UI is organized under [`apps/web/src/features/workspace`](./apps/web/src/features/workspace):

- `page/*` connects the active route to the workspace. `WorkspaceLayout` reads typed route matches and preserves the query and fragment when the workspace handle changes. The header, sidebar and search commands share one set of note actions.
- `details/*`: details sidebar tabs for contents, references, comments, and activity.
- `state/*` owns workspace data, tree state and sidebar persistence. `useWorkspaceActions` composes creation, rename, move, trash and download flows. A delayed rename or move result can only close the editing session that submitted it.
- `editor/*`: CodeMirror editor, bubble menu, note persistence, route note loading, collab helpers, and editor setup.
- `sidebar/*`: workspace tree, drag/drop model, row primitives, rename rows, account menu, and workspace switcher.
- `comments/*`: comment query/mutation hook, thread/message rows, composers, and confirmation dialogs.
- `trash/*`: trash route surface and controller.
- `share/*`: sharing dialog, share list, and share model helpers.
- `notes/*`: note actions, export helpers, move/download dialogs, and history UI/model helpers.

The workspace sidebar owns section order, expansion and the active entry. Both Workspace and Favorites render the same tree. A folder accepts drops into itself. Files and notes resolve to their actual parent, including in Favorites. `sidebar/tree.ts` decides whether a destination allows a move or import. `sidebar/drag.ts` uses that decision for both highlighting and dropping. A rejected drop stops at the target so an ancestor cannot accept it.

Sidebar rows render from entry data and selection state. Menu and drag handlers read the latest committed tree when invoked. Each live edit updates the active note cache. The first edit updates the workspace list for recency sorting. Subsequent edits reuse that entry until the derived title or workspace entries change. Checkpoint events supply the saved timestamp. This grouping only applies to the list. Draft journaling and collaboration still process each edit.

Do not put feature-owned UI or app-level route surfaces back under `apps/web/src/components`. `apps/web/src/components` is reserved for shadcn/ui primitives and genuinely shared cross-feature components.

Client helpers under [`apps/web/src/lib`](./apps/web/src/lib) follow the same domain convention:

  - `workspace/*`: workspace-scoped HTTP helpers, display helpers, names, and workspace navigation clients.
- `editor/*`: markdown/editor commands, CodeMirror extensions, preview extensions, wikilinks, and Yjs anchor helpers.
- `comments/*`, `shares/*`, `profile/*`, `collab/*`, `avatars/*`, and `auth/*`: domain-specific client helpers.
- Shared cross-cutting helpers stay at the root only when they are genuinely generic, e.g. `http.ts`, `query.ts`, `utils.ts`, and `browser-storage.ts`.

## Editing

`WorkspaceContent` chooses the file, folder, Trash or note view. The note view loads in parallel with note data and on deliberate note prefetch. Its `NoteContent` instance is keyed by note ID so comment drafts, editor actions and presence cannot carry over to a different note. File and folder views share the document layout without importing the editor. Offline installation still caches the editor assets.

The workspace applies a browser-local editor mode override keyed by account and note ID to the synced preview defaults. The header, command palette and keyboard shortcut update the same override without writing note content.

The file reader and file backlinks share the same ready-file access check. After authorizing the target, the references service groups inbound links and embeds by source note. It loads only linked notes, files and their active ancestor folders in the same workspace. Guest visibility is projected against those paths for both sources and targets.

CodeMirror mounts tooltips inside the editor scroller so the browser moves them with the text. CodeMirror handles clipping and placement within the editor bounds. Hover previews close on editor scroll. Selection tools, comments and the image picker share range measurements. The editor owns tooltip positioning and groups read-only state and DOM editability in one compartment. Tools and comments each use the same builder for initial setup and reconfiguration, including the handoff to Yjs. Slash commands and wikilinks share suggestion rendering and keyboard controls. Each trigger owns its matching rules and insertion logic. Both suggestion keymaps run before Visual list continuation. The comment tooltip keeps a stable factory as its Yjs anchor moves. React keys the composer by draft or thread identity so only a different conversation resets the input. Markdown code and list decorations share one pass over the visible ranges.

The properties table, formatting toolbar and file and language pickers load on first use. A failed download leaves the editor mounted. The editor registers a CodeMirror facet for inline actions. Image and language controls send typed requests to the owning React editor through that facet. Destroying the view clears its request. The image picker’s virtual anchor uses the editable content as its context so the positioning library observes the editor scroller.

Current editor flow is collaborative-first:

- Load the route note through workspace-scoped APIs.
- Prefer the collaboration WebSocket for live editing and persistence.
- Replay pending offline edits through the revision-based sync API. Local files use explicit native saves.
- Snapshot into `note_versions` for history.
- Collapse short-lived edit buffers into `note_version_attributions` when a snapshot is created; do not retain permanent per-keystroke history.

The workspace keeps up to two recently hidden Yjs writers for up to eight seconds during note switches. Each owns its socket, document, journal and writer lock. Leaving a note removes its presence and UI callbacks. Leaving note navigation, switching workspaces or accounts, going offline, losing the socket or reaching the deadline closes hidden writers.

Every return still needs an authorized session. A writer can resume only for the same account, workspace, room and endpoint, with a writable online session, a document containing the fresh checkpoint and no conflicting or unsaved draft. Otherwise `collab/note-recovery.ts` follows the usual recovery path. The editor presents review and storage messages. A network event during review must leave the proposed merge intact.

Each session pairs Markdown and Yjs state from one revision. The permission query also reads the stored Yjs checkpoint. Writers catch up over the socket. Readers of an active note receive a snapshot from the live room, including edits awaiting a checkpoint. If the room closes during this read, the server rereads the checkpoint. This preserves Yjs positions without forcing a save.

The room checks the sender and recipients against the directory before admitting content. A single traversal of the note and its live ancestors must reach a root in the same workspace. It supplies the resources for inherited access checks. A Worker can share that snapshot across up to 16 messages already queued when the read starts. Later content requires another read, even if a disconnect notification was lost. An accepted update keeps its author and remains eligible for persistence after access changes. Rewrites require their own permission check before admission. Locking or trashing a note requires a successful final save and closes input. Standalone writes verify all contributors before saving.

On Cloudflare, two `EditorAccess` Durable Objects split live permission checks by note ID. Each groups up to 64 room requests over 20 ms, then detaches the batch before reading D1. The query keeps each request's index through recursive ancestry, grant checks and result delivery. These objects hold no document content or cached decisions. A failed read cannot authorize an update. Socket admission still checks D1 directly.

The sidebar can reflect a lock or unlock immediately. Before replacing the session, the editor waits for pending workspace writes and requests fresh credentials. A mismatch between `X-Classy-Account` and the signed-in account returns HTTP 403 with `account_changed`. That response requires sign-in. An ordinary access denial invalidates the note query.

`collab/note-persistence.ts` journals document changes for the lifetime of the binding. A transient socket disconnect pauses server checks. Browser offline mode detaches the transport and keeps the local writer alive. Access denial stops recovery. If storage failed, the editor keeps the only copy read-only and retains the exit warning. Disposal closes the transport before releasing the writer lock.

## Realtime updates

Classy uses two realtime channels with separate ownership:

- Yjs WebSocket owns document content, cursor/presence state, and collaborative editing.
- Workspace SSE owns product-state invalidations and lightweight sidebar/tree patches.

Route SSE updates through TanStack Query. See [workspace events](docs/features/collaboration.md#realtime-product-events) for cache targets and scopes.

Reconnect behavior is intentionally narrow:

- Always invalidate `workspaceEntries` after the SSE connection opens or reconnects.
- If a note route is active, invalidate only that note's comments.
- Do not invalidate active note content from SSE. The editor content is owned by Yjs, and SSE must not remount CodeMirror or replace the active Y.Doc.

The Node server delivers workspace invalidations to in-process SSE listeners. Workers use Durable Object topics. These notifications are transient. The events table records durable activity separately.

## Activity

Recent viewers are separate from the change history. The events endpoint returns the latest shared view per eligible member with the member’s display name and avatar. It excludes the requesting user, guests and members who opted out. The list covers up to 20 people from the last 90 days.

The note Activity panel merges four sources:

- `note_versions`: content snapshots and version actors.
- `note_version_attributions`: per-version "who changed what" hunks for the history UI.
- `comment_threads` / `comment_messages`: comment additions and currently visible resolution state.
- `events`: durable structural and sharing activity.

Durable activity events are stored in `events` with `workspaceId`, structured actor fields (`actorKind`, `actorUserId`, `actorAgentId`), `type`, resource identity, optional parent resource identity, JSON `data`, and `createdAt`. Note-scoped activity is read through `GET /api/workspaces/:workspaceId/notes/:noteId/events`; responses expose formatted `actor` data.

Current durable note activity event types:

| Event | Metadata |
| --- | --- |
| `note.created` | `name`, `parentFolderId`; duplicates also include `sourceNoteId`, `sourceName`. |
| `note.renamed` | `name`, `oldName`, `parentFolderId`. |
| `note.moved` | `name`, `oldName`, `oldParentFolderId`, `parentFolderId`, `oldPath`, `newPath`. |
| `note.locked` / `note.unlocked` | `name`, `locked`. |
| `note.trashed` | `name`, `parentFolderId`. |
| `note.restored` | `name`, `oldName`, `oldParentFolderId`, `parentFolderId`. |
| `note.duplicated` | `name`, `copyNoteId`, `copyName`. |
| `share.created` / `share.updated` / `share.removed` | `resourceName`, `accessLevel`, `previousAccessLevel`, `granteeType`, `granteeId`, `inviteId`, `email`. |
| `ref.rewritten` / `ref.rewrite_conflict` | Ref rewrite service payload. |

Do not store user-private state such as favorites in shared durable events. Favorites are per-user preferences and should not appear in shared workspace Activity.

The Node API calls its own room operations directly. Workers dispatch the same operations to the owning Durable Object. Internal HTTP requests use the same input schemas and require a shared secret. Checkpoints and rewrites require positive confirmation. Readers waiting for a closing room can time out while its writer continues trying to save. See [collaboration](docs/features/collaboration.md#active-room-rpc).

## Storage roots

Do not expose `locations` as a primary product concept yet. Start with one default workspace tree. Later, mounted folders can map a folder to another storage backend/path without changing the main sidebar model.

## Drive writes and attribution

Workers handle device and tree operations directly. Each document object serializes its own revisions, including the original revision read during publication recovery. The first socket registers the note in D1 before checking permissions. The final disconnect stays registered through the last checkpoint. The object persists cleanup intent locally until D1 confirms removal. An alarm retries failed flushes and index cleanup, skipping removal when an editor has reconnected. A clean idle room reloads its next base from the directory. Workspace invalidation targets these rooms in bounded batches and falls back to all notes on index read failure. Only cursor traffic can reuse a successful check for up to one second. Document messages always check access again.

Both product deployments use the same Yjs WebSocket provider in the web editor. Both entry points use the same Hono API and room state machine. A room owns one permanent file ID, a monotonically increasing revision log, conflict records, operation receipts and compacted Yjs updates. The Worker uses one SQLite Durable Object per file and immutable R2 keys. Node takes an exclusive SQLite lock for the volume, opens one database per file and writes content-addressed bytes by atomic rename. These databases are separate from the SQLite workspace directory.

A write includes its base revision and a device-scoped operation ID. Reconcile stale replacements against the saved base before editing the shared text. Persist divergent input as a reviewable conflict. Write the publication intent before external storage, then atomically commit the revision, Yjs delta and receipt, clearing the intent. The next authorized request resumes an interrupted publication. A title-derived path is recorded alongside its content in the same revision. Browser sessions receive Yjs updates over WebSockets. The replica fetches authorized snapshots. The Rust replica records an outgoing operation before sending it and retains displaced files under the sync folder's hidden `.classy` directory.

The sync API checks workspace permissions for the signed-in account or device owner. Device scopes and revocations live in the directory. Recovered operations must pass those checks again before changing a note. See [integration tests](docs/development/testing.md#shared-document-and-sync).
