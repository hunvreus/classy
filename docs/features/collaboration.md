# Collaboration

Classy uses Yjs for note content collaboration and SSE for workspace-level product events. The two channels have separate ownership: Yjs owns document state and cursor/presence awareness; SSE owns sidebar/tree/comment invalidations.

## Runtime shape

- App/API server: Hono under `/api/*`.
- Live connections use the Yjs WebSocket protocol on the Node server or a per-note Durable Object.
- Browser editor: CodeMirror + `y-codemirror.next` + `WebsocketProvider`.
- Browser cache uses per-account note snapshots and a separate draft journal.
- Storage: `notes.content` is the materialized Markdown text; `note_states.ydoc` stores the full Yjs document state; `note_versions` stores history snapshots; `note_version_attributions` stores collapsed per-version actor hunks.

`pnpm local` (alias `pnpm dev`) starts the web client, API and collaboration server. The app exposes `GET /api/collab/:noteId/session`; the editor uses that payload to connect to the collab server.

## Session contract

`GET /api/collab/:noteId/session` returns one of two shapes:

- Read-only: `{ locked: true, room, endpoint, initialState, initialContent }`
- Writable: `{ locked: false, room, endpoint, token, expiresAt, initialState, initialContent, user }`

Writable sessions include a short-lived token. The token payload is `{ userId, noteId, room, access: 'write', exp }`.

`initialContent` and `initialState` describe the same revision. A reader has no WebSocket to receive edits made since the last save. For a note that is still being edited, the session therefore takes both values from the active room in one read. This preserves comment anchors and gives offline comparisons the latest text without triggering a save. Inactive rooms and explicitly locked notes use the stored checkpoint.

The collab server validates:

- HMAC signature.
- Expiry.
- Room/note match.
- `access: 'write'`.
- Current note edit permission.
- Current note lock state.

Target token TTL is 60 seconds. The browser refreshes by re-requesting a session.

When a note opens, the editor can show a read-only snapshot while the collaboration session loads. The session attaches to the same editor and keeps the current selection within the new text. Editing requires both a writable session and permission to edit the note.

## Persistence

Room bootstrap is server-owned:

- If `note_states.ydoc` exists, load it into the room.
- Otherwise initialize a new Yjs doc from `notes.content`.
- Clients never seed authoritative initial content.

Opening a note while signed in automatically saves it in this browser. Production builds served over HTTPS or localhost cache the app, workspace navigation, the last 20 opened notes, and up to 64 MiB of referenced workspace attachments. Unsynced drafts are exempt from the note limit. Leave the app open while files download. Browser storage quotas and eviction still apply. Open a recent note’s link or return to the app to work offline. Other workspace actions generally need a connection.

A connected desktop folder keeps its synced Markdown and assets on disk independently of the browser limits. Once the first sync finishes, local editors can keep working without a connection. The desktop watcher resumes synchronization when the service returns. Paused connections need to be resumed.

The local journal keeps the original Markdown base, current copy and unconfirmed Yjs operations. A live save clears a matching draft only after the server confirms durable text. If the server is still saving, the connected editor checks once more after a pause. A failed check keeps the draft for recovery. The publisher checks account identity and edit access. An operation already present in the server snapshot stays confirmed even when a collaborator has undone its visible effect. When the snapshot cannot establish this, the journal compares the saved base, current revision and local text.

Startup and reconnect also check other notes. Background replay leaves overlapping edits and invalid or oversized submissions for review in the affected note. Drive accepts up to 128,000 UTF-16 code units in a single offline edit. If the server rejects the size of an edit, Classy offers one revision against the latest document. A second rejection retains the revised copy for a later attempt. If an attachment has disappeared from device storage, review marks its position with `[Missing attachment]`. Remove or replace each marker before publishing. Background sync cannot publish that placeholder. Attachment cleanup runs after receipt confirmation and cannot turn a confirmed save into a reported failure. **Later** keeps the original draft and opens a read-only copy with **Retry**. Changing notes cancels the review. **Keep current** discards the local draft. **Publish edited copy** persists the reviewed text before attempting the write. A lost reply resends the original operation ID, base and text. Edits made during publication remain separate until that request is acknowledged.

Explicit sign-out asks before discarding local drafts and queued uploads. Session revocation removes cached server responses while preserving unsent drafts for the same account.

Pasting or dropping a file into a disconnected editor saves the bytes locally and inserts a temporary Markdown comment. On reconnect the editor reserves the file, uploads the bytes and replaces the comment with its link before replay.

Sidebar files dropped offline are queued in browser storage. On reconnect, Classy checks the account and destination permissions. If completion is uncertain, check the destination before selecting Retry to avoid duplicates.

Node saves after about two seconds without edits, after 30 seconds of continuous editing, on room close and on shutdown. It waits for the previous room’s final write before opening a replacement. The Worker records each update in the document’s SQLite log before broadcasting it. A pause of 1.5 seconds triggers a checkpoint. During continuous typing, the Worker spreads the first checkpoint across a 1.5 to 5 second window to avoid simultaneous writes from many rooms. Subsequent checkpoints use the full five-second window. The room also saves when the final socket leaves.

A checkpoint stores Markdown, Yjs state, changed links and history metadata together. Previously admitted edits retain their authorship when a collaborator loses access before the save. An independent write must verify every contributor. A missing, locked or trashed note rejects the checkpoint and closes editor input. Lock and Trash request a final save first.

The Worker answers a client's WebSocket close frame immediately. Room cleanup stays in the document queue so the final save and removal from the connected room index finish in order.

Transient storage failures preserve pending work. On the Worker, a new alarm retries within 15 seconds, including after the final socket disconnects. An idle room with no pending updates reads the next base from the directory. Automatic link updates leave locked notes unchanged and record a rewrite conflict.

The Worker sends rewrites to the note’s Durable Object even when no editor is connected. It serializes them with joins and live edits. The room checks the expected Markdown before applying a rewrite and confirms success after the flush. An identical retry can confirm the saved result. A different edit against the same obsolete base conflicts. Drive records the accepted revision and picks up newer text on its next read.

Short-lived edit buffers record actors and text ranges. Node and Workers limit each before and after preview to 64,000 UTF-16 code units without splitting surrogate pairs. The saved document and edit offsets retain the full change. Adjacent typing or deletions by one author can share a row within a checkpoint. A cursor jump, author change or truncated edit ends the run. When a `note_versions` checkpoint is inserted, those buffers are collapsed into one compact `note_version_attributions` payload and pruned. Permanent history records who changed each range in that version.

## Yjs document shape

The persisted Yjs document is intentionally narrow:

- Room name: `notes/:noteId`.
- Authoritative shared text: `doc.getText('content')`.
- Stored state: `note_states.ydoc`, encoded with `Y.encodeStateAsUpdate(doc)`.
- Materialized fallback: `notes.content`, derived from `doc.getText('content').toString()`.

Do not add new top-level Yjs maps, arrays, XML fragments, or awareness-owned durable state without documenting the migration path first. Any future document-shape change must define:

- how existing `note_states.ydoc` rows are read;
- how missing or invalid state is repaired;
- how `notes.content` remains a faithful Markdown materialization;
- how active rooms and inactive stored state are migrated consistently;
- how version snapshots and attribution payloads continue to map to the materialized Markdown text.

If a stored Yjs update is invalid, the server repairs it by rebuilding a new doc from `notes.content`. That makes `notes.content` the emergency recovery source, not the normal collaboration source.

## Active room RPC

The Node server registers the room operations in process. Workers send them to each note’s Durable Object. A separate Node caller can use the internal HTTP listener. Every internal request requires `COLLAB_INTERNAL_SECRET`. Only `GET /health` and `HEAD /health` are public on this listener.

| Request | Result |
| --- | --- |
| `POST /internal/state` | Read active Markdown. Set `includeState` to `true` to include matching base64url Yjs bytes in `initialState`. Callers can load inactive notes from storage. |
| `POST /internal/checkpoint` | Confirm all requested active rooms have saved. An idle note stays closed. |
| `POST /internal/refs` | Verify the text, apply replacements to the live Yjs document and return `applied`, `inactive` or `conflict`. |
| `POST /internal/presence` and `POST /internal/presence/list` | Update or read agent awareness with an explicit expiry. |
| `POST /internal/invalidate` | End connections affected by an access change. |
| `GET /internal/metrics` | Read process-local room and connection counts. |

A caller waiting for a previous room to finish saving gets a retryable error after 10 seconds. The closing writer retains its document and retries independently. A missing or invalid response from a configured room service cannot authorize a direct database write.

## Permission changes

Lock and Trash ask active rooms to finish saving and close editor input before the directory change. A failed checkpoint stops the change. Comment anchoring also requests a checkpoint but keeps editors connected.

Permission changes trigger a best-effort disconnect. Each content message also checks the sender and all recipients in one directory read, including membership, inherited and public shares, account and workspace suspension, locks and deletion. Up to 16 messages already queued together on the Worker can share a check. Any message received after the read starts needs a fresh content check. A missed disconnect cannot grant access to later edits. A failed check stops the message. The Worker may reuse a successful check for up to one second for cursor packets only. The room echoes awareness heartbeats so a lone editor can distinguish an idle connection from a broken one.

## Realtime product events

Workspace SSE uses `GET /api/events?workspaceId=:workspaceId`. Apply updates to the TanStack Query cache.

| Event | Client behavior |
| --- | --- |
| `entry.created` / `entry.updated` / `entry.restored` | Upsert the folder or note in `workspaceEntries`. |
| `entry.content` | Advance the note timestamp and expire stale session, history and search data. Preserve the live body and the rest of the tree. |
| `entry.removed` | Remove the item from `workspaceEntries`. |
| `entries.invalidate` | Invalidate `workspaceEntries`. |
| `comments.invalidate` | Invalidate comments for the specified note or, if unscoped, the workspace. |
| `refs.invalidate` | Invalidate references for the specified notes or, if unscoped, the workspace. |
| `activity.invalidate` | Refresh the relevant activity queries. |

SSE must not replace active editor content. Active note content is owned by Yjs.

The single-node server delivers workspace events directly to local SSE listeners. Workers use Durable Object topics. Refetch the authorized view after reconnecting.

## Environment

- `COLLAB_WS_URL` is an optional browser-facing Worker endpoint. It defaults to the app origin with `ws` for HTTP or `wss` for HTTPS. HTTPS requires a secure socket, and a remote app cannot use a loopback socket. Node serves the socket on the app origin.
- `COLLAB_ALLOWED_ORIGINS`: optional comma-separated browser origins accepted by the collab WebSocket upgrade handler.
- `COLLAB_TOKEN_SECRET`: HMAC secret for short-lived write tokens. Required.
- `COLLAB_INTERNAL_URL`: app-server URL for collab invalidation/ref rewrites.
- `COLLAB_INTERNAL_SECRET`: server-only secret for collab internal endpoints. Required when internal calls are enabled.

## Reliability requirements

- First connect failure must keep persisted note content visible.
- Disconnected/offline state must be explicit and must not be reported as missing note access unless the server returned a permanent 403/404.
- Reconnect must resync without blanking editor state.
- Unsynced writable editor updates must survive reloads after a note has loaded once in that browser.
- Token auth failure should trigger session refresh before surfacing a hard error.
- Drift between materialized Yjs text and `notes.content` should be logged with note/room metadata.
