# Deployment

## Single node

The [Compose project](../../ops/hetzner/compose.yml) and backup scripts in `ops/hetzner` work on a Linux server with persistent storage. Point a hostname at the server and allow inbound TCP ports 80 and 443 for Caddy. See [infrastructure commands](../../ops/README.md) if you also need to provision a host.

Run the setup helper from a clean checkout with Docker Compose v2.24+ and the [pinned Node version](../../.node-version). Replace `notes.example.org` with your host throughout.

For GitHub sign-in, register an OAuth app with homepage `https://notes.example.org` and callback `https://notes.example.org/api/auth/callback/github`. Create a private file outside the checkout with `umask 077` and `touch "$HOME/classy-input"`. Set its permissions to `600`. Use your own values for these settings.

```dotenv
ACME_EMAIL=ops@example.org
GITHUB_CLIENT_ID=replace-with-client-id
GITHUB_CLIENT_SECRET=replace-with-client-secret
EMAIL_PROVIDER=none
```

This configuration disables email delivery. See [sign-in and mail settings](../../.env.example) for other providers. The helper preserves an existing volume and credentials. Check the dry run before applying it and stop if the host or volume is wrong.

```sh
node ops/setup.mjs docker --domain notes.example.org --input "$HOME/classy-input" --dry-run
node ops/setup.mjs docker --domain notes.example.org --input "$HOME/classy-input"
(cd ops/hetzner && docker compose config --quiet && docker compose build app && docker compose up -d --wait)
node ops/setup.mjs docker --health
```

The server acquires the SQLite volume lock before applying migrations from `packages/server/db/migrations`. Caddy proxies HTTP and WebSocket upgrades to the same process. Never scale out writers on one volume. Verify sign-in, simultaneous edits and attachment access before and after a restart. Run the following maintenance commands from `ops/hetzner`.

## Deploy an existing image

Use `./deploy.sh` from `ops/hetzner` on the Linux host. The default `CLASSY_IMAGE=classy:local` builds the standard server from source. For a verified release, pull the exact image by digest or load the verified archive with `docker load -i`. Set `CLASSY_IMAGE` in `.env` to that local reference and keep it with the matching configuration and volume backup.

Run `docker compose config --images app` to confirm the effective reference, then run `./deploy.sh`. A missing image stops the deployment. Explicit Compose build commands can replace a custom tag with a standard build, so keep them out of this workflow. Check `docker compose images app`, readiness, sign-in and a file download after startup.

## Backup and restore

Run `./backup-data.sh` during a maintenance window. It stops the app for the duration of the archive, including attachments, then restarts it. Restrict access to the archive as it includes private notes and credentials. Use encrypted storage. Configure `./sync-backups.sh` or `./sync-backups-r2.sh` for off-host copies. See [maintenance timers](../../ops/hetzner/ansible/README.md).

Run `./restore-data.sh /absolute/path/to/archive.tar.gz` with a trusted archive. Use an absolute path because the script changes into its own directory before opening the file. It requires Python 3, validates archive paths, restores to a new volume and verifies SQLite integrity and the content hashes of stored note revisions. Set `CLASSY_DATA_VOLUME` in `.env` to the reported volume name, then run `./deploy.sh`. Keep the previous volume until you verify access, edits, sharing and file downloads. To revert the volume selection, restore its name and redeploy the matching image.

## Cloudflare

Follow the [Worker guide](worker.md) for the experimental deployment, local testing and recovery limits. Review the [migration sequence](migrations.md) before upgrading an existing database. The single-node archive only covers the Node deployment.
