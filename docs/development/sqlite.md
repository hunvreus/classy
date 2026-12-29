# Single-node setup

The SQLite build runs the web app, auth, collaboration and job runner in one Node process. Use one local filesystem volume per instance. Forward HTTP and WebSocket upgrades to port 3000. The private collaboration listener uses loopback port 1234 by default. Set `COLLAB_WS_PORT` to change it.

## Setup

Use an empty directory or a verified volume with the same migration history. Pre-release volumes with the old SQL sequence require a separate conversion. Never delete migration records to force an upgrade. A `.importing` marker means the transfer is incomplete. Startup stops before opening any databases. Repeat the transfer into a new directory or restore a verified backup. Never remove the marker to force startup.

Run the server from the Classy root directory. Set the same working directory in a service manager so migrations, dependencies and static assets resolve together. Use the Node and pnpm versions from the repository. Configure `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `COLLAB_TOKEN_SECRET`, `COLLAB_INTERNAL_SECRET` and one sign-in method using [the deployment example](../../ops/hetzner/.env.example). Generate separate random secrets. Production needs `CLASSY_DOMAIN` and an HTTPS auth URL matching it.

```sh
pnpm install --frozen-lockfile
pnpm build
CLASSY_VOLUME=.data/classy node --env-file=.env .output/server/index.mjs
```

For Docker, supply a production env file and a TLS reverse proxy with WebSocket support. Keep the volume writable by the image's node user.

```sh
docker build -t classy-local .
docker run --name classy --env-file .env.production -p 127.0.0.1:3000:3000 -v classy-data:/app/.data classy-local
```

Set `READINESS_TOKEN` to restrict `/api/ready` and send the matching `X-Readiness-Token` header from probes. Without the token, the Node handler allows anonymous checks. Docker Compose requires the token. Allow at least 60 seconds for shutdown in the service manager. On SIGTERM, the server stops taking requests and claiming jobs, completes any active job, flushes document rooms and releases the volume. After 55 seconds it exits with an error if shutdown is still in progress.

Startup locks the volume and applies the ordered SQL files from `packages/server/db/migrations` in one transaction. It rejects changed migrations. Back up the entire volume with the process stopped before upgrading. Restore into a fresh volume and start the matching image. Keep the previous volume until the restored instance passes sign-in, document, attachment and sharing checks.

For example, to clone a stopped Docker volume for a recovery check, create a new named volume by mounting it at the writable image path. The original stays read-only.

```sh
docker run --rm -v classy-data:/backup:ro -v classy-recovered:/app/.data \
  --entrypoint sh classy-local -c 'cp -a /backup/. /app/.data/'
```

See [testing](testing.md) for SQLite integration tests and [Workers](worker.md) for D1 setup.
