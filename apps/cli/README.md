# Classy agent CLI

Use `classy-agent` to read and edit Classy notes over the API. To sync a folder, use [Drive](https://classy.md/docs/guides/connect-drive/).

## Install

With Node.js 22.12 or later, run these commands from any directory.

```sh
npm install --global classy-cli
classy-agent help
```

For the version bundled with a [Classy release](https://github.com/hunvreus/classy/releases), download its `classy-cli-*.tgz` file. Run `npm install --global ./classy-cli-0.1.1.tgz` from the download directory, using the downloaded filename. For development, run `npm install --global ./apps/cli` from the repository root.

## Read a note

[Create a read-only API key](https://classy.md/docs/guides/api-key/#create-a-key) for one workspace. In Bash, set the origin of the issuing server and enter the key at the hidden prompt.

```bash
export CLASSY_AGENT_BASE_URL=https://app.classy.md
read -rs -p "API key: " CLASSY_AGENT_TOKEN
export CLASSY_AGENT_TOKEN
classy-agent me
classy-agent resources
```

Check the workspace in `grants`. Replace `note_123` with a note ID from `resources`.

```sh
export CLASSY_AGENT_NOTE_ID=note_123
classy-agent snapshot
```

You can also pass the ID directly, as in `classy-agent snapshot note_123`.

## Edit a note

Use a write-enabled key and a test note. Read a fresh snapshot, review the text and copy the target block’s `ref` and the snapshot’s `mutationBase.token`. Replace both placeholders below. This command replaces the entire block.

```sh
classy-agent replace-block blk_abc --text "Revised text." --base-token 'REVIEWED_TOKEN'
classy-agent snapshot
```

Check the updated Markdown. If the server reports `stale_base` or `stale_block_ref`, review a new snapshot before retrying. Without `--base-token` the CLI fetches the latest token immediately before writing.

See the [command reference](https://classy.md/docs/cli-commands/) for `--file` input, ranges, find and replace, batch edits and presence. Run `unset CLASSY_AGENT_TOKEN` when done.

## Codex skill

The package includes `skills/classy-agent/SKILL.md`. After a global install, find it under `$(npm root --global)/classy-cli/skills/classy-agent`.
