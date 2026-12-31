# Testing

Tests should prove behavior before refactors and catch regressions after cleanup. Prefer focused tests around the subsystem being changed, then run broader checks when behavior crosses boundaries.

## Commands

- `pnpm test` runs the agent CLI, unit and server tests. The preview tests run the Worker service in Miniflare with local DNS and HTTP fixtures, so they make no requests to public sites.
- `pnpm test:sqlite` runs the database suites on a temporary, migrated SQLite database.
- `pnpm test:d1` runs the same suites against the Worker transaction adapter with a local SQLite binding. It checks staged reads, conditional batches and the 100-parameter limit. Use the Worker integration runs for platform behavior.
- `pnpm test:agent` checks OAuth with PKCE, revocation, the agent SDK, MCP tools, live events and cursor replay on isolated Node and Worker instances after a web build. Use `node scripts/test/accounts.mjs --access-only` to verify invite acceptance and revocation.
- `pnpm typecheck` checks TypeScript boundaries and usage.
- `pnpm typecheck:worker` checks the Worker adapters and runtime bindings. After `pnpm build`, run `pnpm build:worker` to bundle the Worker and client assets locally.
- `pnpm check:unused` audits files, dependencies and exports. Review each finding. Generated files, route entry points and shared UI primitives can need explicit ignores.
- `pnpm build` builds the production web client and Node server.
- After `pnpm build`, run `pnpm exec playwright-core install firefox` and `node scripts/test/deployment.mjs`. This checks that sign-in, onboarding, note links, editor shortcuts and settings work in the standard build. It also uses separate browser sessions to test the Google return page, the desktop exchange, manual reopening, refresh and a denied Drive sign-in. Provider responses and the OS handoff are simulated.
- `node --test scripts/test/setup.mjs scripts/test/release-host.mjs` checks the setup helpers and desktop sign-in requirements. `python3 -B scripts/test/release-assets.py` checks the release package lists and checksums with Python 3.11 or newer. Run `python3 -B scripts/test/release-flow.py` to check build provenance, draft recovery and registry retries without publishing.
- `node scripts/test/local.mjs` builds the local launcher in a temporary directory and checks provider redirects, the desktop exchange, email delivery and restart with simulated providers. A separate fixture breaks and repairs a shared import at startup and during development. It checks that the running API survives the error and saving the contract alone triggers recovery.
- Test the agent CLI with `node --test apps/cli/test/*.mjs`. On macOS or Linux, run `node scripts/test/agent-package.mjs .output` to check the archive contents and run `classy-agent help` from an isolated global install.
- To test both packaged CLIs together, also run `pnpm build:cli` and `node scripts/test/accounts.mjs --node-only --packages-only`. The test installs the tarballs in a temporary directory, compares the uploaded image bytes, publishes a note explicitly and looks it up with a read-only API key.
- `docker build -t classy:verify . && bash scripts/test/container.sh classy:verify` checks Caddy, app readiness, the login page and a SQLite backup and restore with a file revision. It uses a temporary Compose project, synthetic credentials and disposable volumes. The Docker host needs read access to the temporary directory.

## Measure a cold start

After `pnpm build` and `pnpm exec playwright-core install firefox`, run `node scripts/test/accounts.mjs --startup-only`. Use `--node-only` or `--worker-only` to isolate SQLite or local D1. Each runtime serves the production client to 30 fresh browser contexts per scenario. The server is already running. Authenticated scenarios start with only a test session cookie. Timed contexts block service worker registration so closing a page cannot start a full offline download during the next visit.

The timer runs from navigation until the target stays visible through a paint opportunity. The targets are the enabled email input, the new account’s name field, the public article containing the test note and the editable document reached through a direct link or a signed-in visit to `/`. The table gives p50, p75 and p95 in milliseconds. Compare builds on the same machine and network. Local timings exclude real network latency, sign-in and time spent entering account details.

Set `CLASSY_STARTUP_TRACE=1` to print response timings, resource paths and decoded byte counts for the test accounts. CI sets `CLASSY_STARTUP_RUNS=1` on Node to check the JavaScript budgets and navigation behavior. Timing is informational. Separate checks delay the live session and workspace list, verify the read-only preview and first save, and confirm that another workspace appears after retry. They also exercise typing during a delayed properties download, profile recovery and desktop sign-out without the sign-in module.

The sidebar test holds the first note’s WebSocket handshake, types in the note, opens another note and returns. It holds the new permission check to verify the preview stays read-only, then checks that both edits reach the server once. A second client verifies that presence disappears while the note is hidden and sends an edit that must appear on return. The test also counts image requests across preview replacement and offline storage, checks image revalidation and verifies that creating a note needs no separate session request.

The lock test pauses the session request during both lock and unlock. It checks that editing stays disabled until the server grants access and that scroll position, the decoded image, table width and the bottom border stay intact.

## Measure editing latency

Install the test browsers with `pnpm exec playwright-core install firefox webkit`. Run one benchmark at a time. Use the same machine, browsers, stylesheet and test code for both revisions. Alternate runs and compare the same note, action and browser. Close unrelated test processes before measuring.

- Run `node scripts/test/editor-benchmark.mjs` for the CodeMirror and Yjs fixture. Each JSON line reports synchronous dispatch time and time to the next animation frame in milliseconds. The fixture finishes any pending parse before timing, warms up with five actions, measures 32 more and checks the final Markdown in both buffers.
- After `pnpm build`, run `node scripts/test/accounts.mjs --node-only --editing-only` for the signed-in app. A temporary account opens notes with 10 and 500 tables. The test types into the first line, with the table of contents closed and open, and checks the server’s saved text. Each `Editing` line reports time from keydown to the expected text in the DOM, then to the first and second animation frames.

The fixture includes prose, mixed Markdown, many small tables, one large table, references and callouts. The Markdown case uses the same source as the 500-table Visual case. Punctuation and line splits alternate insertion and deletion. Cursor moves and selections use text ranges. Table arrows use the editor’s key handlers. The signed-in check includes the workspace, title updates and local persistence. Frame timestamps measure opportunities to paint. They depend on the browser’s refresh cadence and do not measure display latency or a server acknowledgment.

## Expectations

- Add characterization tests before decomposing large modules.
- Add or update tests when changing permissions, parsing, persistence, jobs, exports, notifications, or API contracts.
- Database test files share one temporary SQLite database and run in sequence. Keep fixture IDs unique and exercise concurrent writes within a test.
- Do not remove tests just to make a suite pass.
- For UI or rendering-sensitive changes, use a browser smoke test in addition to build output.

## Code organization refactors

- For mechanical UI moves, run `pnpm typecheck` and `git diff --check` for each committed slice.
- Smoke-test the moved surfaces manually at the end of the pass: login and OTP flow, invite acceptance, public agent page, workspace sidebar tree and menus, note editor load/edit, details tabs, share dialog, agent token creation, workspace settings, and trash.
- Ask for a second review before splitting lifecycle-heavy modules such as editor collaboration setup or optimistic workspace mutations.

## Shared document and sync

After building the web app and debug sync binary, run `node scripts/test/accounts.mjs --tree-only` for isolated Node and Worker Drive tests. The suite checks scoped changes, local and remote saves, offline replay, native helper signals, attachment bytes, conflicts, folder restoration and revocation while idle. Run `pnpm test:sqlite` for the journal and device access checks. Use `--node-only` or `--worker-only` to restrict the runtime.

The Drive recovery tests interrupt the CLI and native provider helper after a successful server write. They restart from the same journal, compare local and remote bytes, and check that retries do not create duplicates. The tests use a loopback proxy and disposable accounts. They do not register a Finder or Explorer drive.

On macOS, `bash scripts/test/desktop.sh --drive-only` repeats these scenarios through the Swift provider bridge. On Windows, CI runs the [engine and tray tests](windows.md#verification) before packaging.

Run a longer sequence of crashes, lost replies, undos and rename collisions with a fixed seed. Reuse the seed, step count and runtime to reproduce a failure.

```sh
CLASSY_DRIVE_STRESS=500 CLASSY_DRIVE_SEED=55201 node scripts/test/accounts.mjs --tree-only --node-only
```

Use the pinned Rust toolchain, Node and pnpm. Install the test browser once with `pnpm exec playwright-core install firefox`. Run `pnpm build` followed by `pnpm test:drive`. This runs Rust filesystem tests, a Firefox check for mode switching, collaborative undo and preview widgets, then `pnpm test:accounts`. The account suite starts Node and local Workers in turn on ports 18810–18812. It uses disposable storage and a local mail sink. No Cloudflare account is required.

The first process uses a test-only storage adapter to fail a checkpoint before writing bytes and lose another acknowledgement after writing them. Expect two 503 responses on each runtime. The restarted process uses normal storage. Recovery must publish the original bytes and title once, including after the client retries. The room tests in `pnpm test` also simulate losing the directory response.

After exporting a workspace, the suite stops each runtime, copies its entire storage directory, moves the original aside and restores the backup to an empty path. It checks the ZIP byte for byte, retries a resolved conflict, checks the room head and confirms that the revoked device and former collaborator still lack access. For Workers this exercises the local emulator’s D1, Durable Object and R2 storage together. Hosted recovery requires a separate drill.

Run `node scripts/test/drive-browser.mjs` to exercise Visual block editing in Firefox. The suite compiles CSS in memory unless you provide a built stylesheet via `CLASSY_EDITOR_CSS`. It checks short dialogs, reduced motion, keyboard focus and a minimum 4.5 to 1 syntax contrast ratio. The checks compare the CodeMirror and Yjs buffers after typing, moving across hidden markers, removing formatting and adjusting nesting.

Two Firefox contexts use separate sign-ins and account preferences. Alice in Visual and Bob in Markdown edit different lines while a Rust replica holds an older base. The check publishes a heading change from disk and verifies the result in both browsers, the server snapshot and the local file. A separate overlapping save must remain private to the originating account. After restarting the server the suite replays that save and its resolution and checks for duplicates. Both Node and local Workers run these checks with a disposable mail sink.

For a local Node run, use `pnpm build`, `cargo build --locked --offline`, then `node scripts/test/accounts.mjs --node-only`. The suite stops its disposable server, reads a synced attachment, edits Markdown on disk and verifies automatic recovery after restart. Firefox checks first-login onboarding, retries a failed agent list, connects, filters and disconnects a personal agent, then opens two notes, disconnects, edits both, pastes an image, reloads offline, reconnects and verifies both server copies. The file viewer checks include a two-page PDF, a one-second WebM, generated WAV audio, an image, a CSV, navigation, copying a link with a test clipboard, and downloading the original file. It checks that the image renders inline before and after an offline reload and checks cache removal on sign-out.

## Connections and filesystem checks

- `cargo test --locked -p classy-sync tree::drive` exercises the provider against temporary directories and a loopback HTTP fixture. It checks deferred remote revisions on last close, metadata-only discovery, on-demand reads, case collisions, atomic replacement, truncate before open, retry safety and eviction. It does not mount a filesystem.
- For live validation on a supported host, use a disposable workspace with two notes and an attachment. Follow the [Drive CLI setup](drive.md#standalone-cli). Confirm listing downloads no bodies, open one note, save in a text editor, and check the resulting web version and author. Stop and reopen with `--offline`. After completion disconnect the network, edit a note, reconnect and check that the edit appears once. Verify access revocation and clean unmount before removing test data.
- `python3 scripts/test/cli.py` checks CLI routing and verifies the launcher passes tokens only through stdin. It uses stand-in binaries.
- After `pnpm build` and `cargo build --locked`, run `node scripts/test/accounts.mjs --node-only` for onboarding, API key and device management, Command+K, live edits and offline recovery in Firefox. Use `--worker-only` to exercise local Workers instead.
- Run `node scripts/test/accounts.mjs --offline-only` to check unsaved property navigation, disconnected tabs, offline images and sign-out cleanup on both runtimes. This also tests a conflict between two accounts. The offline writer keeps their draft after a downgrade to **Can view** and publishes a reviewed merge when editing access returns.

## Desktop local files

On macOS, `pnpm test:desktop` keeps the Editor test window hidden. Run `CLASSY_TEST_VISIBLE=1 pnpm test:desktop` to watch it without taking keyboard focus. The PDF test samples a small colored corner to check which page rendered. The discard prompt checks a temporary draft.

Run `pnpm build` before either suite. CI runs `pnpm test:local-files` separately from the account suite.

**Browser** — Run `pnpm test:local-files` for Firefox with a temporary account, simulated disk access and real workspace uploads. It covers these workflows.

- Connect, retry and switch servers. Check the sign-in layout, toast height, disabled providers, loopback behavior and Drive redirects.
- Edit offline without network requests. Check preferences, Help, Notifications, unread indicators, folder search, refresh, action-only queries, copying paths, keyboard commands, drops and workspace sync controls.
- Open a document with a delayed read. Check the position of the details toggle during loading, desktop and mobile header controls, dates before and after saving, outline navigation and independent scroll borders.
- Copy a file into a workspace. Delay the live session and check that the read-only snapshot becomes editable in the same editor.

**Native** — Run `pnpm test:desktop` on each platform. On headless Linux run `xvfb-run -a dbus-run-session -- pnpm test:desktop`. The test runs against both `127.0.0.1` and `localhost` with a local mail sink, temporary files and in-memory Drive credentials.

The native checks cover packaged sign-in, policy links in both sign-in views, incompatible server responses, saved server names, server selection, settings, browser callbacks and email sign-in. They also exercise offline OS handoff, filesystem dates on open and first save, Mac app menu commands, mixed file and folder selection, nested search results, trusted file access, remote isolation, save conflicts, uploads, sync recovery and sign-out.

Follow the [desktop checks](desktop.md#verification-and-distribution) for real provider approval, OS file associations and credential storage.
