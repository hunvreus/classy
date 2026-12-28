# Cloudflare Workers

## Local development

Use Node and pnpm from the repository pins. Build the static web client, apply the shared migrations to **local** D1, and start the product Worker from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm exec wrangler d1 migrations apply DIRECTORY --local --config apps/worker/wrangler.app.jsonc
pnpm dev:edge
```

Apply the shared D1 migrations before starting the Worker. The initial schema includes the connections index used for collaboration sign-in. Use a new database for the first public baseline. Pre-release migration records cannot be reused.

Put local secrets in `apps/worker/.dev.vars` and exclude that file from version control. Set `BETTER_AUTH_URL=http://localhost:8787` and distinct random values for `BETTER_AUTH_SECRET` and `COLLAB_TOKEN_SECRET`. The Worker derives the browser WebSocket origin from `BETTER_AUTH_URL`. Set `COLLAB_WS_URL` only for a separate WebSocket endpoint. For email sign-in, set `EMAIL_PROVIDER=resend`, `EMAIL_FROM` and `RESEND_API_KEY`. These settings send real email. The automated integration suite substitutes a local mail capture adapter and uses temporary databases, buckets and secrets.

For a custom Worker using [Cloudflare Email](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/), add `"send_email": [{ "name": "EMAIL" }]` to the target's Wrangler configuration. Set `EMAIL_PROVIDER=cloudflare` and `EMAIL_FROM` to a bare address on an enabled sending domain. The Worker requires both the sender and the binding to offer email codes. [Local delivery is simulated](https://developers.cloudflare.com/email-service/observability/local-development/sending/) unless you opt into a remote binding. Keep local codes and logs private. The standard setup helper uses Resend for email.

`pnpm typecheck:worker` checks the Worker graph. `pnpm build:worker` runs a Wrangler dry run. After `pnpm build`, use `pnpm test:accounts` with the pinned Rust toolchain to exercise the same two accounts on Node and Workerd. The suite checks denial before sharing, Yjs collaboration, agent presence, concurrent creation, nested folder sync, revocation, restart, background exports, ZIP contents, offline editing and logout. The same suite interrupts writes before and after local R2 accepts the bytes. It restarts with the production storage adapter and verifies a single revision per operation.

The application Worker serves the Vite assets and Hono API. D1 holds the directory, grants, jobs and materialized note data. A document Durable Object owns the active Yjs document and the per-file Drive journal. Its SQLite log records changes before broadcast. An alarm checkpoints Markdown and authorship to D1. The object restores a compacted snapshot plus pending updates after eviction. R2 holds immutable Drive objects and application files. Event topics relay transient workspace and user invalidations to SSE clients. A scheduled handler claims jobs from D1.

Keep the `EDITOR_ACCESS` binding and Durable Object migration `v2` in custom Worker configurations. This class groups live permission checks from different rooms into fresh D1 reads. Wrangler applies the class migration during deployment. It needs no additional D1 database or stored permission data.

D1 transaction callbacks stage writes and only read previously committed data. Keep callbacks safe to retry. Avoid read-after-write dependencies, mutation results and external side effects. Use `db.transaction` and select only the columns needed for the decision. D1 checks those results again inside the atomic batch before applying writes. For large reads, `transactionAt` accepts one scalar query covering all dependencies, including any job lease. Use `transactionWithSnapshot` to read data and its matching revision together. See the [transaction rules](../../ARCHITECTURE.md#cloudflare-runtime) before choosing a revision.

**Before upgrading an existing installation**, pause requests, room writes and scheduled jobs. Back up the matching directory, journals and files. Review the [migration and rollback requirements](migrations.md) before running the deployment helper.

The checked-in Wrangler configuration contains no remote database ID. Keep development data separate from hosted environments.

## Local preflight

After installing dependencies, put GitHub or Google client settings or the Resend settings above in a private file outside the repository. Register the appropriate local callback at `http://localhost:8787/api/auth/callback/github` or `/google` under the same callback path. Only use a dedicated test provider. SMTP is unavailable on this target.

```sh
node ops/setup.mjs worker-local --input "$HOME/classy-worker-input" --dry-run
node ops/setup.mjs worker-local --input "$HOME/classy-worker-input"
```

This writes `apps/worker/.dev.vars` with local origins and separate signing and readiness secrets. Build, migrate local D1 and start Wrangler as above. In another terminal run `node ops/setup.mjs worker-local --health`. This only probes HTTP health, readiness and configured sign-in methods. Run `pnpm test:accounts` for the two-runtime integration exercise, including simulated mail and scheduled work.

## Experimental deployment

Use [Install on Cloudflare](https://classy.md/docs/self-hosting/cloudflare/) for prerequisites and provider configuration. Use a clean checkout, an unused hostname and disposable data. The private input includes the account ID in `CLOUDFLARE_ACCOUNT_ID` and the provider settings above.

```sh
node ops/setup.mjs worker --domain notes.example.org --input "$HOME/classy-worker-input"
pnpm build
node ops/setup.mjs worker plan
```

The following commands create billable resources, apply migrations and publish the app. Confirm the account, domain and revision first.

```sh
node ops/setup.mjs worker provision
node ops/setup.mjs worker deploy
node ops/setup.mjs worker --health
```

`ops/cloudflare/worker.mjs` derives a temporary Wrangler config from the checked-in file. Keep `ops/cloudflare/.env` private and back it up after provisioning. It pins the account, Worker name, domain, D1 ID and credentials. Wrangler receives app secrets in a temporary private JSON file. Use a dedicated checkout per target. Deployment changes the schema before publishing, so a failed upload can leave migrations applied. Follow [Cloudflare maintenance](https://classy.md/docs/self-hosting/cloudflare-maintenance/) for upgrade checks.

Verify these points during a hosted rehearsal:

- Bind DIRECTORY to an isolated D1 database and BYTES to an isolated R2 bucket. Supply a private configuration with the correct database ID. Apply [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/) in order. The Worker does not run startup migrations.
- Preserve the [SQLite Durable Object migrations](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/) for `Document`, `Topic` and `EditorAccess`. Check [Worker-first routing](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/) for API, note sockets and discovery paths as well as SPA fallback for page visits.
- Use [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/) for production credentials. Check HTTPS and WSS origins, provider callbacks, mail delivery and [scheduled execution](https://developers.cloudflare.com/workers/configuration/cron-triggers/) of the minute job drain and hourly cleanup.
- Quiesce requests, room writes and scheduled work before taking a recovery point. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) alone cannot recover [room storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) or [R2 bytes](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/). Rehearse a coordinated recovery into an isolated environment. Compare directory revisions, pending Yjs edits, attachment hashes, revocations and job receipts before re-enabling traffic.

Local migrations, Workerd tests and the dry run do not verify remote bindings, public TLS, production limits or a coordinated restore. Keep this target experimental until the hosted checks pass.
