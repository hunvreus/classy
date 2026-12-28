#!/usr/bin/env bash
# Exercise the production image and backup scripts without a production env or published ports.
set -euo pipefail
fixture=
if [[ -n ${2:-} ]]; then fixture=$(cd "$2" && pwd); fi
cd "$(dirname "$0")/../.."
image=${1:?Pass the local image tag}
docker image inspect "$image" >/dev/null
mkdir -p .tmp
umask 077
stage=$(mktemp -d "${TMPDIR:-$PWD/.tmp}/container.XXXXXXXX")
project="classy-test-$(openssl rand -hex 6)"
cp ops/hetzner/{compose.yml,Caddyfile,backup-data.sh,restore-data.sh,deploy-env.sh,deploy-lock.sh} "$stage/"
cd "$stage"
stage=$PWD
export COMPOSE_PROJECT_NAME="$project" CLASSY_IMAGE="$image" CLASSY_DATA_VOLUME="$project-data"
export BACKUP_DIR="$stage/backups" DEPLOY_LOCK_DIR="$stage/lock"
unset COMPOSE_FILE COMPOSE_ENV_FILES
cat > .env <<ENV
CLASSY_DOMAIN=classy.test
ACME_EMAIL=ops@classy.test
BETTER_AUTH_URL=https://classy.test
BETTER_AUTH_SECRET=$(openssl rand -hex 32)
COLLAB_TOKEN_SECRET=$(openssl rand -hex 32)
COLLAB_INTERNAL_SECRET=$(openssl rand -hex 32)
READINESS_TOKEN=$(openssl rand -hex 32)
EMAIL_PROVIDER=none
GITHUB_CLIENT_ID=fixture
GITHUB_CLIENT_SECRET=$(openssl rand -hex 32)
ENV
if [[ -n "$fixture" ]]; then cat "$fixture/env" >>.env; fi
cleanup() {
  if [[ $? != 0 ]]; then docker compose logs --tail 30 app || true; fi
  docker compose down --volumes || true
  docker volume rm "$project-data" >/dev/null 2>&1 || true
  if [[ -n "${restored:-}" ]]; then docker volume rm "$restored" >/dev/null 2>&1 || true; fi
  rm -rf "$stage"
}
trap cleanup EXIT
docker compose run -T --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile
check() {
  docker compose up --no-build --no-deps -d app
  docker compose exec -T app node -e '
    (async () => {
      const origin = "http://127.0.0.1:3000"
      const deadline = Date.now() + 60000
      while (true) {
        const response = await fetch(origin + "/api/health", { signal: AbortSignal.timeout(3000) }).catch(() => null)
        if (response?.ok) break
        if (Date.now() >= deadline) throw Error("App failed its startup health check within 60 seconds")
        await new Promise(resolve => setTimeout(resolve, 500))
      }
      for (const path of ["/api/ready", "/login"]) {
        const headers = path === "/login" ? {Accept: "text/html"} : {"X-Readiness-Token": process.env.READINESS_TOKEN}
        const response = await fetch(origin + path, {headers})
        if (!response.ok) throw Error(path + " returned " + response.status)
      }
    })()'
  if [[ -n "$fixture" ]]; then docker compose exec -T app node < "$fixture/check.cjs"; fi
}
check
# Include a real revision and its bytes so hash verification cannot pass on an empty database.
docker compose exec -T app node -e '
  const fs = require("node:fs")
  const hash = require("node:crypto").createHash("sha256").update("test revision").digest("hex")
  const root = process.env.CLASSY_VOLUME
  fs.mkdirSync(root + "/bytes", {recursive: true})
  fs.writeFileSync(root + "/bytes/" + hash, "test revision")
  const db = new (require("node:sqlite").DatabaseSync)(root + "/check.room.sqlite")
  db.exec("CREATE TABLE revisions (hash TEXT)")
  db.prepare("INSERT INTO revisions VALUES (?)").run(hash)
  db.close()'
bash backup-data.sh
bash restore-data.sh "$BACKUP_DIR"/*.tar.gz | tee restore.log
restored=$(sed -n 's/^Restoring to new volume \([a-f0-9]\{64\}\)$/\1/p' restore.log)
test -n "$restored"
docker compose down --volumes
export CLASSY_DATA_VOLUME="$restored"
check
docker compose exec -T app node -e '
  const fs = require("node:fs")
  const root = process.env.CLASSY_VOLUME
  const db = new (require("node:sqlite").DatabaseSync)(root + "/check.room.sqlite", {readOnly:true})
  const {hash} = db.prepare("SELECT hash FROM revisions").get()
  if (fs.readFileSync(root + "/bytes/" + hash, "utf8") !== "test revision") process.exit(1)
  db.close()'
echo "Container readiness and SQLite restore passed"
