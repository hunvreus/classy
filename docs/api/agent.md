# Agent API contract

This document defines the v0 contract for Classy agents. Most of the route surface is implemented; limitations are listed in [Implementation Status](#implementation-status).

Current implementation covers scoped agent tokens, resource discovery, note state/snapshot reads, direct edits, comment operations, presence/events, and selected file routes.

General API strategy lives in [`concepts.md`](./concepts.md). Private app routes are code-owned and are not duplicated as an endpoint catalog.

## Use an API key

1. Open **Settings → Connections → API keys** and click **Create API key**. Choose access, expiration and workspaces. Copy the secret once and store it outside your code.
2. Copy the API base URL from **Workspace settings → API & MCP**. Set `CLASSY_API_URL` to that URL including `/api/agent`. Load `CLASSY_AGENT_TOKEN` from your secret store.
3. Check your access and use a workspace ID from the response to list its resources.

```sh
curl -H "Authorization: Bearer $CLASSY_AGENT_TOKEN" "$CLASSY_API_URL/me"
curl -H "Authorization: Bearer $CLASSY_AGENT_TOKEN" \
  -H "X-Workspace-Id: $CLASSY_AGENT_WORKSPACE_ID" "$CLASSY_API_URL/resources"
```

See the [TypeScript SDK](#typescript-sdk) for a client example. Before editing, read a fresh snapshot. On HTTP 409, review the latest changes before retrying.

## References

The shape is based on:

- Jot: simple CLI-friendly read, comment, and edit flows.
- Proof: state/snapshot reads, opaque block refs, `baseToken`, conflict-safe edits, comments, presence, and event streams.

Classy differs in one important way: the bearer token identifies the agent. Clients do not get to assert arbitrary authorship with a `by` field. The server derives actor identity from the token.

## Principles

- Keep one HTTP API surface; do not mirror every app route under a second API tree.
- Use `/api/agent/*` only for agent-specific workflows: setup, capability discovery, state/snapshot, edits, ops, presence, and events.
- Use only the workspace file routes listed under [Files](#files) with agent bearer auth.
- Keep route handlers thin and put auth, permissions, mutation, and Yjs/collab behavior in server services.
- Return deliberate response shapes. Do not return raw DB rows.
- Direct edit and rewrite writes are conflict-safe through returned `mutationBase.token` preconditions. Comment operations are at-least-once: retrying `comment.add` or `comment.reply` after a lost response can create duplicates because v0 does not persist idempotency keys.

## Auth

The REST API accepts personal API keys in the Authorization header.

```http
Authorization: Bearer clsy_agt_...
```

Token behavior:

- Store hashed tokens, never raw tokens.
- Show raw tokens only at creation.
- Show token prefixes after creation.
- Track name, role, scope, expiry, creation time, last-used time, revocation time, and creator.
- Enforce token scope through the same permission rules used by workspace membership and resource sharing.

Optional client identity:

```http
X-Agent-Instance-Id: codex-local-123
```

`X-Agent-Instance-Id` identifies one running agent process for presence and diagnostics. It is not an authority boundary.

## Actor context

Server services should accept an actor context instead of assuming every caller is a session user:

```ts
type ActorContext =
  | { kind: 'user'; userId: string }
  | { kind: 'agent'; agentId: string; tokenId: string }
```

The actor context controls audit fields, comments, events, and rate limits.
A personal connection projects current memberships and direct shares into request-local grants. Selected workspaces, workspace policy and the approved access level cap those grants. A null workspace selection means all current and future workspaces.

For agents with access to multiple workspaces, specify `workspaceId` on discovery/search/create requests or send `X-Workspace-Id`. Note requests use the workspace that contains the note. File requests use the workspace in the URL path. These take precedence over a query parameter or header. `GET /api/agent/me` returns the owner's ID and the workspace ID for each grant.

## Roles

Agent roles are scoped to a workspace, folder, or note.

| Role | Capabilities |
|---|---|
| `view` | Read state/snapshot, read comments/marks, read files in granted workspace/folder scope, read events, send read-only presence. |
| `comment` | Everything in `view`, plus add/reply/resolve/unresolve comments. |
| `edit` | Everything in `comment`, plus direct block edits, full rewrite as a last resort, create notes and folders within workspace/folder scope, upload and rename files, and update note/folder content where supported. |

To move an attachment, the connection needs `edit` access to both folders. Its owner must have Full access to the source and at least Can edit on the destination. The workspace root requires membership.

The maximum connection role is edit. Account, credential and administrative handlers require a human session.

## Discovery

### Connection discovery

Read `/llms.txt` on the Classy app host for installation-specific MCP and API instructions. The app’s `/llms-full.txt` also lists API routes. Both use the public origin configured by `BETTER_AUTH_URL`. The documentation site publishes a [Markdown directory](https://classy.md/llms.txt) and [full manual](https://classy.md/llms-full.txt).

### `GET /.well-known/agent.json`

Machine-readable product discovery. The `connections` and `apiBase` URLs identify the current installation. The `mcp` object includes the server URL, transport, OAuth metadata URLs and setup guide.

Response:

```json
{
  "name": "Classy",
  "docs": "https://classy.md/docs/api/agent/",
  "auth": { "type": "bearer", "tokenPrefix": "clsy_agt_" },
  "endpoints": {
    "me": "GET /api/agent/me",
    "resources": "GET /api/agent/resources",
    "createNote": "POST /api/agent/notes",
    "state": "GET /api/agent/notes/{noteId}/state",
    "snapshot": "GET /api/agent/notes/{noteId}/snapshot",
    "edits": "POST /api/agent/notes/{noteId}/edits",
    "ops": "POST /api/agent/notes/{noteId}/ops",
    "presence": "POST /api/agent/notes/{noteId}/presence"
  }
}
```

## Local agent tools

Create an API key in **Settings → Connections** and choose the workspaces it can access. Set `CLASSY_AGENT_TOKEN` in the local MCP host’s secret environment, `CLASSY_AGENT_BASE_URL` to the Classy origin and `CLASSY_AGENT_WORKSPACE_ID` to the selected workspace ID.

### Hosted MCP

Use the Streamable HTTP endpoint `/api/mcp` on the Classy origin. The client discovers protected resource metadata, registers and requests the `classy` scope with OAuth authorization code and PKCE S256. Request `offline_access` for refresh. Confirm the client, redirect URI, permissions and workspace selection in the browser. Disconnect in Connections to revoke the grant.

### Local MCP and skill

From a checkout with dependencies installed, configure the client to launch `pnpm --silent mcp` over standard input and output. Use the repository root as the working directory. The server exposes `classy_me`, `classy_list`, `classy_search`, `classy_read`, `classy_create`, `classy_replace` and `classy_comment`. Configure the three environment variables on the MCP host. Keep credentials out of prompts and committed configuration. The default server is `http://127.0.0.1:3210`.

The [Classy skill](../../skills/classy/SKILL.md) is bundled in the checkout. Copy its directory into the agent’s skill directory to enable it. Run `pnpm test:agent` for a local stdio round trip, including conflict and revocation tests.

### TypeScript SDK

Use the workspace source package `@classy/agent` in a TypeScript runtime. A snapshot supplies the exact base token for a write. On HTTP 409, read again and review the changes. Never automatically replay a create or comment after an uncertain response.

```ts
import { createClassyClient } from '@classy/agent'

const client = createClassyClient({
  origin: process.env.CLASSY_AGENT_BASE_URL!,
  token: process.env.CLASSY_AGENT_TOKEN!,
  workspaceId: process.env.CLASSY_AGENT_WORKSPACE_ID,
})
const page = await client.list()
const note = page.resources.find(item => item.type === 'note')
if (note) console.log((await client.read(note.id)).markdown)
```

## Agent CLI

The separate `classy-agent` command edits documents over the API. For filesystem access use the [Drive CLI](../development/drive.md#standalone-cli) with a device token.

Install the packaged CLI with Node.js 22.12 or newer. Create an API key in **Settings → Connections**. Give it access to a test workspace. By default the CLI fetches a snapshot before edits. Pass `--base-token` with a previous snapshot’s `mutationBase.token` to require that version. Use `--all` to replace every match and `--` before positional text beginning with two hyphens.

```bash
npm install --global https://github.com/hunvreus/classy/releases/download/v0.1.10/classy-cli-0.1.0.tgz
export CLASSY_AGENT_BASE_URL=http://127.0.0.1:3210
read -rs -p "API key: " CLASSY_AGENT_TOKEN
export CLASSY_AGENT_TOKEN
classy-agent me
classy-agent resources
```

Environment:

- `CLASSY_AGENT_TOKEN`: required bearer token.
- `CLASSY_AGENT_NOTE_ID`: default note id for note commands.
- `CLASSY_AGENT_BASE_URL`: optional origin; defaults to `http://127.0.0.1:3210`.
- `CLASSY_AGENT_INSTANCE_ID`: optional instance id for presence diagnostics.

Supported commands:

```bash
classy-agent me
classy-agent resources
classy-agent state [noteId]
classy-agent snapshot [noteId]
classy-agent edit [noteId] '<operations-json>'
classy-agent replace-block [noteId] <ref> (--text <markdown> | --file <path>)
classy-agent insert-before [noteId] <ref> (--text <markdown> | --file <path>)
classy-agent insert-after [noteId] <ref> (--text <markdown> | --file <path>)
classy-agent replace-range [noteId] <fromRef> <toRef> (--text <markdown> | --file <path>)
classy-agent find-replace-doc [noteId] <oldText> <newText> [--all]
classy-agent find-replace-block [noteId] <ref> <oldText> <newText> [--all]
classy-agent presence [noteId] --select <anchor>:<head> [--status <status>] [--summary <text>]
```

The CLI does not replace the raw API contract below. It is a safer default for agents that struggle to assemble curl calls, stale `baseToken` handling, or edit request JSON.

### `GET /api/agent/me`

Returns the authenticated agent, token metadata, grants and capabilities.

Response:

```json
{
  "agent": {
    "id": "agent_123",
    "name": "Codex",
    "ownerUserId": "user_123",
    "workspaceId": "workspace_123"
  },
  "token": {
    "prefix": "clsy_agt_abcd1234",
    "expiresAt": "2026-06-03T13:25:27.965Z",
    "lastUsedAt": "2026-05-29T04:12:00.000Z"
  },
  "grants": [
    {
      "workspaceId": "workspace_123",
      "scopeType": "workspace",
      "scopeId": null,
      "role": "edit"
    }
  ],
  "capabilities": ["state", "snapshot", "events", "presence", "comment", "edit", "files"]
}
```

## Resource discovery

### `GET /api/agent/resources`

Lists resources visible to the connection in the selected workspace. A direct note share does not expose its parent folder. If several grants cover the same note, the listing and note state both use the highest access level allowed by the connection and workspace.

Query:

- `type=note|folder|file`
- `parentId`
- `limit`
- `cursor`

Response:

```json
{
  "resources": [
    {
      "type": "note",
      "id": "note_123",
      "workspaceId": "workspace_123",
      "parentFolderId": null,
      "name": "Launch plan",
      "updatedAt": "2026-05-29T04:12:00.000Z",
      "role": "edit"
    }
  ],
  "nextCursor": null
}
```

### `GET /api/agent/search`

Searches names and the full saved Markdown of notes you can access. For text matches, `snippet` shows up to 180 characters around the first match. Live edits appear in search after the next checkpoint. The result limit applies after access checks.

Query:

- `q`
- `type=note|folder|file`
- `limit`

Response:

```json
{
  "results": [
    {
      "type": "note",
      "id": "note_123",
      "workspaceId": "workspace_123",
      "name": "Launch plan",
      "snippet": "Current launch milestones...",
      "role": "edit"
    }
  ]
}
```

## Note state

### `GET /api/agent/notes/:noteId/state`

Canonical read surface for visible Markdown plus comments, provenance, and mutation metadata.

Query:

- `kinds=comment,provenance`

Response:

```json
{
  "note": {
    "id": "note_123",
    "workspaceId": "workspace_123",
    "parentFolderId": null,
    "name": "Launch plan",
    "locked": false,
    "updatedAt": "2026-05-29T04:12:00.000Z"
  },
  "markdown": "# Launch plan\n\nDraft text.",
  "mutationBase": {
    "token": "mt1:abc123",
    "revision": 42,
    "generatedAt": "2026-05-29T04:12:00.000Z"
  },
  "permissions": {
    "role": "edit",
    "canComment": true,
    "canEdit": true
  },
  "marks": [
    {
      "id": "comment_123",
      "kind": "comment",
      "quote": "Draft text.",
      "resolved": false,
      "thread": [
        {
          "id": "message_123",
          "actor": { "kind": "agent", "id": "agent_123", "name": "Codex" },
          "text": "Can we clarify this?",
          "createdAt": "2026-05-29T04:12:00.000Z",
          "root": true
        }
      ]
    }
  ],
  "_links": {
    "snapshot": "/api/agent/notes/note_123/snapshot",
    "edits": "/api/agent/notes/note_123/edits",
    "ops": "/api/agent/notes/note_123/ops",
    "presence": "/api/agent/notes/note_123/presence",
    "events": "/api/agent/notes/note_123/events/stream"
  }
}
```

`state` is the source of truth for comments. Use `snapshot` only for block refs and edit operations.

## Snapshot

### `GET /api/agent/notes/:noteId/snapshot`

Returns a block-oriented snapshot for conflict-safe edits. When someone is editing the note, the snapshot includes the live text.

Optionally pass the resource listing’s `updatedAt` as `version`. An outdated timestamp returns HTTP 409. A matching timestamp can still include newer live edits. Review the returned Markdown and use its `mutationBase.token` for the next write.

Response:

```json
{
  "note": {
    "id": "note_123",
    "workspaceId": "workspace_123",
    "name": "Launch plan"
  },
  "markdown": "# Launch plan\n\nDraft text.",
  "mutationBase": {
    "token": "mt1:abc123",
    "revision": 42,
    "generatedAt": "2026-05-29T04:12:00.000Z"
  },
  "blocks": [
    {
      "ref": "blk_opaque_1",
      "ordinalRef": "b1",
      "type": "heading",
      "markdown": "# Launch plan"
    },
    {
      "ref": "blk_opaque_2",
      "ordinalRef": "b2",
      "type": "paragraph",
      "markdown": "Draft text."
    }
  ]
}
```

Rules:

- `blocks[].ref` is opaque and must be used only with the returned `mutationBase.token`.
- `ordinalRef` is display/debug metadata, not a write target.
- Re-read `snapshot` before retrying after a stale base or invalid ref.

## Entry creation

### `POST /api/agent/folders`

Creates a folder for an edit-role agent. Workspace-scoped grants may create root folders or folders anywhere in the workspace. Folder-scoped grants may create folders in that folder or its descendants. Note-scoped grants cannot create folders.

Body:

```json
{
  "parentFolderId": null
}
```

### `POST /api/agent/notes`

Creates a note for an edit-role agent. Workspace-scoped grants may create root notes or notes in any workspace folder. Folder-scoped grants may create notes in that folder or its descendants. Note-scoped grants cannot create sibling notes.

Body:

```json
{
  "parentFolderId": null,
  "content": "# Project home"
}
```

`parentFolderId` and `content` are optional. Omitting `content` creates the standard untitled note. The response is a fresh snapshot containing the new note ID, Markdown, block refs, and mutation base.

## Direct edits

### `POST /api/agent/notes/:noteId/edits`

Applies direct Markdown edits through the authoritative collab/Yjs mutation path. The `baseToken` body field is the write precondition; stale tokens return `stale_base`.

Query:

- `dryRun=1` validates without writing.
- `return=minimal` omits fresh snapshot data.

Body:

```json
{
  "baseToken": "mt1:abc123",
  "operations": [
    {
      "op": "replace_block",
      "ref": "blk_opaque_2",
      "block": { "markdown": "Final text." }
    },
    {
      "op": "insert_after",
      "ref": "blk_opaque_2",
      "blocks": [{ "markdown": "## Next steps" }]
    }
  ]
}
```

Supported operations:

- `replace_block`
- `insert_before`
- `insert_after`
- `delete_block`
- `replace_range`
- `find_replace_in_block`
- `find_replace_in_doc`

Operations run in order against one snapshot. A replaced block keeps its reference within the batch. Removing a block or replacing a range retires those references. After a document-wide replacement, reuse references only for untouched blocks. A stale reference aborts the batch before publication. Selection offsets refer to the final Markdown.

`insert_before` and `insert_after` may omit `ref` only when the supplied snapshot contains no blocks. This initializes an empty note. Ref-less inserts against non-empty notes return `precise_ref_required`.

Response:

```json
{
  "ok": true,
  "revision": 43,
  "appliedCount": 2,
  "selection": {
    "anchor": 12,
    "head": 23
  },
  "mutationBase": {
    "token": "mt1:def456",
    "revision": 43
  },
  "snapshot": {
    "blocks": []
  }
}
```

`selection` is the post-edit range in the resulting Markdown. Active editor clients may render it as the agent's remote selection, then collapse it to a caret at `head`.

## Operations

### `POST /api/agent/notes/:noteId/ops`

Applies comment operations and full rewrite.

Use `ops` when the human should review or when the change is not a precise block edit.

Single operation:

```json
{
  "type": "comment.add",
  "baseToken": "mt1:abc123",
  "anchor": {
    "quote": "Draft text.",
    "prefix": "",
    "suffix": "",
    "blockRef": "blk_opaque_2"
  },
  "text": "Can we clarify this?"
}
```

Batch envelope:

```json
{
  "baseToken": "mt1:abc123",
  "operations": [
    {
      "type": "comment.reply",
      "markId": "comment_123",
      "text": "Fixed.",
      "resolve": true
    }
  ]
}
```

The v0 implementation currently applies one operation per request. Requests with more than one operation are rejected with `bad_request`; multi-operation batches are reserved until the operations service has transaction-aware batch semantics.

A successful `comment.add` returns the resolved Markdown range as `selection` with UTF-16 `anchor` and `head` offsets. In a comment batch, the last added thread supplies the range. Other operations return a null selection. Connected editors briefly highlight that range, then show the agent caret at its end.

Comment operations use `baseToken` to ensure the caller read the current note text, but comments have their own state. Retrying `comment.add` or `comment.reply` with the same base token can create duplicate comments if the original response was lost.

Implemented operation types:

- `comment.add`
- `comment.reply`
- `comment.resolve`
- `comment.unresolve`
- `rewrite.apply`

Rewrite example:

```json
{
  "type": "rewrite.apply",
  "baseToken": "mt1:abc123",
  "content": "# Rewritten note\n\nNew Markdown."
}
```

`rewrite.apply` requires `edit` role and should be treated as a last resort.

## Files

Agent file support should reuse existing file endpoints with bearer auth instead of adding duplicate `/api/agent/files/*` routes.

Supported agent file routes:

- `GET /api/workspaces/:workspaceId/files/:fileId/content`
- `GET /api/workspaces/:workspaceId/files/resolve?noteId=:noteId&href=:href`
- `POST /api/workspaces/:workspaceId/files/reserve`
- `POST /api/workspaces/:workspaceId/files/:fileId/content`
- `PATCH /api/workspaces/:workspaceId/files/:fileId`

Rules:

- Reading files requires `view` access through workspace or folder scope. A note reference to a file does not grant file access by itself.
- Uploading, reserving, renaming, or moving files requires `edit` on the destination workspace/folder scope.
- The server checks the owner’s current access and workspace policy on every file mutation.
- A note share alone cannot authorize a file reservation. The destination folder must be editable.
- Inserting a file link into a note is still a note edit through `/edits`.
- Permanent file delete is not part of the agent v0 contract.

## Presence

### `POST /api/agent/notes/:noteId/presence`

Signals what the agent is doing. Presence is advisory and expires automatically.

Body:

```json
{
  "status": "editing",
  "summary": "Replacing the launch checklist",
  "selection": {
    "blockRef": "blk_opaque_2"
  }
}
```

Statuses:

- `reading`
- `thinking`
- `commenting`
- `editing`
- `waiting`
- `completed`
- `error`

Response:

```json
{
  "ok": true,
  "expiresAt": "2026-05-29T04:13:00.000Z"
}
```

## Events

Events are wake signals. They are not the canonical source of note content or comments.

### `GET /api/agent/notes/:noteId/events/pending`

Pass the last processed event ID as `after` to read subsequent events. Omit it or pass `0` for all retained events. IDs are opaque and scoped to a note. Save `nextCursor` after processing a batch.

The replay window holds up to 500 events per note. It can expire earlier, including on restart. If the response includes `"reset": true`, fetch a fresh snapshot and refresh any comment or file data you use. Use the returned cursor for the next poll.

Response:

```json
{
  "events": [
    {
      "id": "evt_123",
      "type": "text.settled",
      "createdAt": "2026-05-29T04:12:00.000Z",
      "data": {
        "revision": 43
      }
    }
  ],
  "nextCursor": "evt_123"
}
```

### `GET /api/agent/notes/:noteId/events/stream`

A new stream starts with future events. Reconnect with the last processed ID in `Last-Event-ID` or `after` for replay. The header takes precedence. Use `after=0` for the retained window. On a `reset` event, refresh the note before acting on subsequent signals.

The stream carries these notifications.

- `text.settled` signals saved text, including automatic link rewrites.
- `comments.changed` and `files.changed` signal a change to comments or referenced files.
- `presence.changed` signals agent presence.
- `note.locked` includes `data.locked` for lock and unlock.
- `note.deleted` marks a move to Trash. Loss of access can close the stream before delivery.

Access is checked again on delivery and during heartbeats. A disconnected or slow reader can reconnect with its last processed ID. Use the response’s `X-Request-Id` when reporting a connection failure.

### `POST /api/agent/notes/:noteId/events/ack`

Acknowledges a retained event for this agent and instance. Keep your own cursor and supply it when reconnecting. An acknowledgment does not change the stream’s starting position.

Body:

```json
{
  "upToId": "evt_123"
}
```

## Content negotiation

Note URLs may eventually support agent-friendly reads:

```http
GET /:workspaceHandle/notes/:noteId
Accept: application/json
```

```http
GET /:workspaceHandle/notes/:noteId
Accept: text/markdown
```

This is optional. It should only be added if direct note URLs need to work as agent entrypoints.

## Errors

Error responses should stay machine-readable:

```json
{
  "error": "Base token is stale",
  "code": "stale_base",
  "details": {
    "currentRevision": 44
  }
}
```

Agent API responses include `X-Request-Id`. Wrapped Agent API error bodies may also include `requestId`; clients should treat it as best-effort during the wider API wrapper rollout.

Conflict/error codes for agent edits:

| HTTP | Code | Meaning | Client action |
|---|---|---|---|
| `400` | `invalid_ref` | Block ref is malformed or impossible to resolve. | Re-read snapshot. |
| `400` | `precise_ref_required` | Operation needs a snapshot block ref. | Re-read snapshot and use `blocks[].ref`. |
| `409` | `base_token_required` | Write omitted `baseToken`. | Re-read state/snapshot and retry. |
| `409` | `stale_base` | Document changed since the base token. | Re-read state/snapshot and retry. |
| `409` | `stale_block_ref` | Block ref does not belong to the supplied base token. | Re-read snapshot and retry. |
| `409` | `ambiguous_match` | Search/anchor matched more than one target. | Use a block ref or tighter quote. |
| `404` | `anchor_not_found` | Search/anchor target no longer exists. | Re-read and choose a new anchor. |
| `413` | `mutation_too_large` | Mutation exceeds allowed size. | Split the change. |
| `429` | `rate_limited` | Token exceeded rate limit. | Back off and retry. |

## Implementation status

Implemented now:

- Personal API keys, MCP authorization and scoped access through [Connections](../features/agents.md).
- `GET /api/agent/me`
- `GET /api/agent/resources`
- `GET /api/agent/search`
- `POST /api/agent/folders`
- `POST /api/agent/notes`
- `GET /api/agent/notes/:noteId`
- `GET /api/agent/notes/:noteId/comments`
- `POST /api/agent/notes/:noteId/comments`
- `GET /api/agent/notes/:noteId/state`
- `GET /api/agent/notes/:noteId/snapshot`
- `POST /api/agent/notes/:noteId/edits`
- `POST /api/agent/notes/:noteId/ops` for comments and `rewrite.apply`
- `POST /api/agent/notes/:noteId/presence`
- `GET /api/agent/notes/:noteId/events/pending`
- `GET /api/agent/notes/:noteId/events/stream`
- `POST /api/agent/notes/:noteId/events/ack`
- Agent bearer auth on selected file routes.
- `/.well-known/agent.json`

Not implemented yet:

- Reviewable suggestions for users and agents.
- Durable replay across restarts and evictions. The Worker shares a bounded replay window per note across requests. The single-node server keeps the window in memory.
- Full server-wide actor context. The agent API has one, but older app services still mostly take user IDs.
- Direct edits go through active Yjs rooms when editors are connected. Current implementation sends one minimal text replacement transaction; granular block/range Yjs transactions are still future work.
