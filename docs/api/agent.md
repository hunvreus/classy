# Agent API contract

Use the [public API reference](https://classy.md/docs/api/agent/) for routes, request bodies, responses and errors. [Create a personal key](https://classy.md/docs/guides/api-key/) to test an integration. The [API conventions](concepts.md) cover shared behavior.

## Implementation rules

- Publish the REST and MCP entry points at `/.well-known/api-catalog` as an [RFC 9727 linkset](https://www.rfc-editor.org/rfc/rfc9727.html). Derive it and the connection instructions from the same public manifest. Use the configured installation origin and keep workspace data out of discovery responses.
- Keep agent-specific handlers under `/api/agent`. Reuse the [workspace file endpoints](https://classy.md/docs/api/agent/#files) and recheck access on every mutation. Administrative routes require a human session.
- Keep handlers thin. Services own grants, live document reads, mutations and conflict checks. Validate public request shapes in [requests.ts](../../packages/server/src/agents/requests.ts).
- Hash tokens at rest. Reveal a key only once. Retain the prefix, name, role, scope, creator, expiration, last use and revocation time for management.
- Use `X-Agent-Instance-Id` for diagnostics and presence only. It conveys no authority.

## Actor context

Resolve the connection owner’s current memberships and direct shares on each request. Workspace policy, approved access and selected workspaces cap those grants. A null selection covers current and future workspaces. Keep the connection identity for audit records, comments, events and rate limits.

Use `workspaceId` or `X-Workspace-Id` to select a workspace for discovery, search and creation. A note’s workspace or the workspace in a file path takes precedence over either selector.

## GET /api/agent/me

The [current connection](https://classy.md/docs/api/agent/#current-connection) exposes the owner and granted workspaces. Resource discovery falls back to the owner’s default workspace if authorized, then the first grant. The [connection policy](../features/agents.md) applies to personal keys and OAuth grants.

## Mutation and recovery

- Read the active Yjs room when present. Direct edits and rewrites require the reviewed `mutationBase.token`. Apply ordered block edits as one change. A stale base or retired reference fails the whole batch. Review a new snapshot before retrying.
- The [operations endpoint](https://classy.md/docs/api/agent/#operations) accepts one operation per request. A comment checks the note text but has separate state. Inspect the thread after a lost response to avoid duplicate comments or replies. Check resources before retrying a create.
- Events signal changes. Refresh state for comments and snapshots for block references after disconnects or replay resets. The Worker shares a bounded replay window per note. The single-node server retains it in memory. Clients cannot rely on replay surviving a restart or eviction.

## Local agent tools

### Hosted MCP

Use the Streamable HTTP endpoint `/api/mcp` on the Classy origin. The client discovers protected resource metadata, registers and requests the `classy` scope with OAuth authorization code and PKCE S256. Request `offline_access` for refresh. Confirm the client, redirect URI, permissions and workspace selection in the browser. Disconnect in Connections to revoke the grant.

### Local MCP and skill

From a checkout with dependencies installed, configure the client to launch `pnpm --silent mcp` over standard input and output. Use the repository root as the working directory. The server exposes `classy_me`, `classy_list`, `classy_search`, `classy_read`, `classy_create`, `classy_replace` and `classy_comment`. On the MCP host, set `CLASSY_AGENT_TOKEN` to a personal key, `CLASSY_AGENT_BASE_URL` to the Classy origin and `CLASSY_AGENT_WORKSPACE_ID` to the workspace ID. Keep credentials out of prompts and committed configuration. The default server is `http://127.0.0.1:3210`.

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

Install `classy-cli` with `npm install --global classy-cli` on Node.js 22.12 or later. Run `classy-agent help` for the installed version’s commands. See the [CLI guide](../../apps/cli/README.md) for setup and a version-checked edit. The [Drive CLI](../development/drive.md#standalone-cli) uses a device token for filesystem sync.
