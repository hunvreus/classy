---
name: classy-agent
description: Use when connecting to Classy with an API key, or when asked to read, edit, comment on, or signal presence in a Classy note as an agent. Provides the safe workflow for using the classy-agent CLI, reading snapshots before edits, applying block-ref edits, retrying stale edits, and falling back to the raw Classy Agent API.
---

# Classy agent

## Rules

- Treat the bearer token as a secret. Do not print it back unless the user explicitly asks.
- Prefer the `classy-agent` CLI when it is available.
- Use raw HTTP endpoints only when the CLI is unavailable.
- Read `snapshot` before direct edits. Pass `--base-token` with that snapshot’s `mutationBase.token` to apply only the change you reviewed.
- Use stable `blocks[].ref` values for edits. Do not use ordinal refs for writes.
- Do not use full-document rewrites unless the user explicitly asks for a rewrite.
- If an edit returns `stale_base` or `stale_block_ref`, read `snapshot` again and retry against the latest text.
- Make the smallest precise edit that satisfies the request.

## CLI setup

Follow [the CLI installation guide](https://classy.md/docs/cli/). Create an API key in **Settings → Connections**. Set `CLASSY_AGENT_BASE_URL` to the issuing server origin and provide `CLASSY_AGENT_TOKEN` through the environment. Use `classy-agent resources` to choose `CLASSY_AGENT_NOTE_ID`.

## CLI workflow

Read the note:

```bash
classy-agent snapshot
```

Set `REVIEWED_TOKEN` to the returned `mutationBase.token` and use the block reference from the same response. Read a new snapshot after each edit.

Replace one block:

```bash
classy-agent replace-block <block-ref> --text "Replacement paragraph." --base-token "$REVIEWED_TOKEN"
```

Insert content:

```bash
classy-agent insert-after <block-ref> --text "New paragraph." --base-token "$REVIEWED_TOKEN"
classy-agent insert-before <block-ref> --text "New paragraph." --base-token "$REVIEWED_TOKEN"
```

Replace a range:

```bash
classy-agent replace-range <from-ref> <to-ref> --text "Replacement markdown." --base-token "$REVIEWED_TOKEN"
```

Use exact edit JSON when needed:

```bash
classy-agent edit '[{"op":"replace_block","ref":"blk_...","block":{"markdown":"Replacement paragraph."}}]'
```

Signal presence:

```bash
classy-agent presence --select 10:25 --status editing --summary "Editing selected text"
```

## Raw HTTP fallback

Send `Authorization: Bearer <token>` on every request.

Start with:

```http
GET /api/agent/me
GET /api/agent/resources
GET /api/agent/notes/{noteId}/snapshot
```

Apply edits:

```http
POST /api/agent/notes/{noteId}/edits
```

```json
{
  "baseToken": "mt1:...",
  "operations": [
    {
      "op": "replace_block",
      "ref": "blk_...",
      "block": { "markdown": "Replacement paragraph." }
    }
  ]
}
```

Presence:

```http
POST /api/agent/notes/{noteId}/presence
```

```json
{
  "status": "editing",
  "selection": { "anchor": 10, "head": 25 },
  "summary": "Editing selected text"
}
```
