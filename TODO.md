# TODO

This file tracks unresolved implementation work. See [engineering documentation](docs/index.md) for current behavior and [architecture](ARCHITECTURE.md) for design decisions.

## Desktop and agent sync

- On a signed Mac, verify the Classy Finder icon and two workspace folders with independent pause and download settings. Test removing one with pending writes, then recover unsynced changes on last removal.
- Verify signed Finder, Windows Cloud Files and mounted Linux FUSE with a mixed PNG and ZIP copy. Check issue counts, one notification per new rejection, reveal, retry, remount and byte preservation on each OS.

- Test signed Editor on a clean Mac, installed Windows x64 Editor on Windows, and the Debian package on Linux x64. Check Open With, native pickers, restored access, unsaved quit prompts, credentials, restart and upgrades.
- Verify first launch at app.classy.md, switching hosts, offline recovery, Google and GitHub consent in the default browser, cancellation and sign-out with a theme override. Install standalone Drive alongside Editor to check callback routing.
- Verify delivery of a sign-in code to a controlled inbox using the production email provider before release.

- Exercise the packaged CLI on a clean host with a system keyring. Verify the standalone Windows tray and Linux user service on native hosts, including pairing through **Synced devices**, shutdown, interrupted transfers and restart. Add guided conflict resolution for native Drive providers and verify signed standalone Finder distribution.
- Validate Editor recovery on large local folders and add recovery to the Finder provider.
- Add safe move, rename and trash from disk. Verify stable IDs across ambiguous moves and atomic replacements. Keep new Markdown files in ordinary sync folders private by default. Supported attachments in a synced folder already upload automatically.
- Measure large-folder watcher cost and add incremental local scans and an external replica index.
- Verify hosted MCP OAuth with ChatGPT, Codex and Claude.
- Validate Finder, Explorer and Linux FUSE with real devices, large workspaces, atomic editor saves, eviction, revocation and offline changes.
- Define workspace audit coverage for REST, MCP and device access, including reads, scoped visibility, retention and delivery failure handling. Existing request logs are incomplete.

## Manual accessibility checks

- Verify keyboard focus on formatting toggles, grouped controls, switches and checkboxes in Safari with increased contrast enabled.

- Verify Visual and Markdown selection, the Upload and Workspace tabs, the separate alt text action, image selection, Download in the image options menu and media controls, the link destination field, hover card dismissal on scroll, long selection menus and comment focus during remote edits, and Unlink, caret placement in new Visual code blocks and navigation and keyboard exits across hidden fences and keyboard navigation and focus returning from the language combobox, PDF page navigation, zoom and return to the editor with VoiceOver. Evaluate a selectable PDF text layer for screen readers and search.

- Verify VoiceOver navigation through editable table cells, both add controls, and row and column selection in the context menu.
- Check VoiceOver announcements and focus after retrying an unavailable note and a failed table refresh.
- Verify VoiceOver announces keyboard-selected table cells and heading and list changes when removing formatting with Backspace, navigating nested lists and exiting quotes. Check media controls and truncated workspace titles with VoiceOver too. Firefox checks code block insertion above existing text, first and consecutive headings, stable spacing after Enter, typing and Backspace and unchanged Markdown, keyboard navigation through 500 virtualized rows, aligned cells, linked images, task labels, single-spaced task continuation before bullets, Space and Tab on checkboxes, and remote cursors.

## Optional release checks

- Rehearse the Worker helper on a fresh account with an unused custom domain. Verify D1 migrations, secrets, scheduled jobs, email, WSS, R2 and an upgrade. Implement coordinated per-document journal recovery before recommending this target for critical data.
- Run a sustained, multi-region test with hosted authentication, larger notes, background jobs and reconnect bursts. Measure D1 contention and idle costs. The isolated Worker test covered 1,000 connections with up to 100 active writers for 16 seconds per phase. Verify scheduled recovery and coordinated D1, room and R2 restore separately.
- Verify Google and GitHub consent and cancellation on a signed Mac build with registered callbacks. Local tests simulate the provider response.
- Verify native pickers and Keychain prompts across a real Developer ID release and signed manual upgrade on a clean Mac. Local tests cover WebKit email sign-in, registration, a second process reading Keychain and device revocation. Packaging tests simulate Apple services.

## Exports

- Evaluate whether the DB-backed worker remains sufficient under production export volume before introducing a dedicated queue service.

## Imports

- Add Notion export imports.
- Add a general ZIP import flow once the product decides how arbitrary files map to notes, folders, and attachments.
- Let users inspect all skipped files and link rewrites from a batch upload. The toast shows the first issue and a count of the rest.

## Notifications

- Add account settings for product-update email preferences and a durable retry path for failed Resend contact synchronization.
- Add notifications for access requests and workspace role changes.
- Add a user-level notification center/inbox page if the sidebar popover becomes too limited for filtering, history, or bulk management.
- Add batching and deduping rules for noisy sources, such as repeated mentions/comments on the same note or repeated export failure attempts.
- Add email digest delivery for unread notifications, with a short delay window before sending one-off emails for low-urgency events.
- Add richer email templates for non-export notification types.

## Agent API v0

- Add durable suggestion marks and expose them through `state`.
- Add editor suggestion UI for durable suggestion marks, including inline decorations, accept/reject actions, conflict states, and history/provenance integration.
- Persist agent event cursors across restarts and topic evictions if longer replay is required.
- Move agent rate limits and presence from in-process maps to shared infrastructure before multi-instance deployment; current rate limits are local process guards, not distributed security controls.
- Bind `X-Agent-Instance-Id` to an authenticated token/session identity or otherwise prevent cosmetic presence spoofing between agent instances.
- Add transaction-aware multi-operation agent batches.
- Add persisted Agent API idempotency keys if retry replay becomes a required guarantee; v0 comment operations can duplicate on retry because `baseToken` guards note text, not comment state.
- Improve direct edit attribution for overlapping multi-actor hunks; current history stores collapsed per-version attribution and leaves ambiguous hunks unassigned.
- Replace remaining user-id-only service seams with actor context.
- Evict idle in-memory agent rate-limit buckets for long-lived single-process deployments.
- Add edge/IP throttling for invalid Agent API token attempts if production logs show credential probing or brute-force noise.
- Reintroduce OpenAPI only if an external API contract is stable and validation or generation keeps the spec in sync.

## Editor

- Keep inline code padding continuous when a collaborator places their caret inside a code span. Verify with and without a following footnote.
- Check table and empty-cell announcements with VoiceOver and mixed text, grid and PNG clipboard data from Office on macOS and Windows.
- Check slash and both sidebar shortcuts with non-US keyboard layouts. Verify that partial and nested selections in link labels survive formatting with touch handles on iOS.
- Verify per-note mode persistence, browser storage pressure and draft recovery with large offline attachments on Safari and iOS.

## Files and references

- Add an Obsidian-style knowledge graph view for note/file references, with at least workspace-wide and current-note neighborhood modes.
- Consider moving avatar uploads to the direct-upload reservation/finalize flow if avatar volume or size limits grow. The server caps uploads at 2 MB and stores them in the shared object store.
- Indicate recently touched workspace entries with a transient color state, such as restored folders and moved or renamed files.
- Collapse long Trash paths with an ellipsis breadcrumb segment that opens the hidden middle folders in a dropdown.

## Sharing and permissions

- Fix embedded images showing “not found” for a guest with **Can view** on the folder containing both the note and the image. The shared workspace response currently returns an empty file list. Keep files outside the guest’s access private.
- Decide whether to support direct file grants for sharing a single file without exposing sibling entries.
- Add private/restricted folders and notes if product needs workspace-internal privacy.
- Add draft notes if product needs unpublished workspace content.
- Consider delegated revocation scoped to a single resource when removing a direct share.
- Add optional trash retention policy.

## Hosted deployment

- Reduce startup JavaScript on hosted login, public notes and onboarding. The hosted Worker loads 731,302 bytes on login and public notes and 779,542 bytes on onboarding. Recheck against the 535,000 and 770,000 byte budgets in `scripts/test/startup.mjs`.
- Verify that the live app origin serves anonymous JSON at `/api/navigation/session` and `/api/navigation/auth-methods` before signing the desktop release. The current host redirects to HTML.
- Configure protected signing and release environments, test the tag pipeline, inspect the draft packages and verify the public contact inbox receives security reports.

- Verify public repository and release access before advertising anonymous installation. Exercise public ACME renewal and provider callbacks on a clean VPS.
- Test the deployment extension contract with the hosted runtime before shipping a custom Worker. Verify service-level policy checks across write paths before relying on client limits.

## DevOps

- Add stale-client update detection: expose the deployed build SHA through `/api/version`, check it from the client every 5-10 minutes and when a hidden tab becomes visible, then show a persistent reload prompt when the build changes. Also handle chunk-load failures with a reload-required fallback.
- Extend production readiness beyond the app and worker probes to cover hosted storage and required email services.
- Prefer private-network or edge-allowlisted readiness probes in production; `READINESS_TOKEN` is the fallback when the deployment target cannot keep `/api/ready` internal.
- Remove or replace the temporary client-side navigation perf helper once the current navigation/editor performance pass is complete.
- Add periodic restore drills for SQLite volumes and R2 backups.
- Add backup retention policy: keep a short rolling local window on the server and longer off-server history, such as daily backups for 30 days and monthly backups for 12 months.
