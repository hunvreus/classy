# Classy agent CLI

Use `classy-agent` to read or edit notes over the API. The `classy` and `classy-drive` commands handle filesystem sync. The agent CLI is maintained in [apps/cli](https://github.com/hunvreus/classy/tree/main/apps/cli) and can be packaged independently with npm.

## Install

With Node.js 22.12 or later, install the released package from any directory.

```sh
npm install --global https://github.com/hunvreus/classy/releases/download/v0.1.10/classy-cli-0.1.0.tgz
classy-agent help
```

To work on the CLI from a source checkout, run `npm install --global ./apps/cli` at the repository root instead.

## Configure

Create an API key in **Settings → Connections**. Grant only the workspace access you need. In Bash, set the origin of the server that issued the key and enter the key at the hidden prompt.

```bash
export CLASSY_AGENT_BASE_URL=https://app.classy.md
read -rs -p "API key: " CLASSY_AGENT_TOKEN
export CLASSY_AGENT_TOKEN
classy-agent me
classy-agent resources
```

Choose a note ID from the results and set `CLASSY_AGENT_NOTE_ID` or pass the ID to each command. Keep the token out of source control and logs.

## Read

```bash
classy-agent me
classy-agent resources
classy-agent snapshot
classy-agent state
```

You can also pass a note id explicitly:

```bash
classy-agent snapshot note_123
```

## Edit

For edits based on a specific snapshot, pass its `mutationBase.token` with `--base-token`. By default the CLI fetches a fresh token immediately before each edit. If the server reports `stale_base` or `stale_block_ref`, read the new snapshot and review the changes before retrying.

```sh
classy-agent snapshot
classy-agent replace-block blk_abc --text "Revised text." --base-token "$REVIEWED_TOKEN"
classy-agent snapshot
```

Use your block reference in place of `blk_abc` and set `REVIEWED_TOKEN` to the token from the first snapshot. Check the result in the second snapshot.

Find and replace changes the first match by default. Use `--all` to change every match. Place `--` before positional text that starts with two hyphens. For example, `classy-agent find-replace-doc --all -- '--old' '--new'` uses the note selected by `CLASSY_AGENT_NOTE_ID`.

```bash
classy-agent replace-block blk_abc --text "Replacement paragraph."
classy-agent insert-after blk_abc --text "New paragraph."
classy-agent insert-before blk_abc --text "New paragraph."
classy-agent replace-range blk_a blk_c --text "Replacement markdown."
```

For precise operations:

```bash
classy-agent edit '[{"op":"replace_block","ref":"blk_abc","block":{"markdown":"Replacement paragraph."}}]'
```

For larger text, use a file:

```bash
classy-agent replace-block blk_abc --file ./replacement.md
```

## Presence

```bash
classy-agent presence --select 10:25 --status editing --summary "Editing selected text"
```

## Skill

The Codex skill lives at:

```text
skills/classy-agent/SKILL.md
```

It tells agents to prefer this CLI, read snapshots before edits, use stable block refs, and fall back to raw HTTP only when needed.

For skill registries, publish or reference the skill folder:

```text
skills/classy-agent
```
