#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 /path/to/classy-data-YYYYmmddTHHMMSSZ.tar.gz" >&2
  exit 1
fi

ARCHIVE="$1"
if [[ ! -f "$ARCHIVE" ]]; then
  echo "Backup archive not found: $ARCHIVE" >&2
  exit 1
fi

ARCHIVE_DIR="$(cd "$(dirname "$ARCHIVE")" && pwd)"
ARCHIVE_NAME="$(basename "$ARCHIVE")"

source ./deploy-lock.sh
acquire_deploy_lock
python3 - "$ARCHIVE" <<'CHECK'
import pathlib, sys, tarfile
directory = False
with tarfile.open(sys.argv[1], "r|gz") as archive:
    for item in archive:
        path = pathlib.PurePosixPath(item.name)
        if item.mode & 0o6000 or path.is_absolute() or ".." in path.parts or not (item.isfile() or item.isdir()):
            sys.exit("Unsafe backup entry")
        if path == pathlib.PurePosixPath("directory.sqlite") and item.isfile() and item.size:
            directory = True
if not directory:
    sys.exit("Missing directory database")
CHECK
volume=$(docker volume create)
cleanup() {
  docker volume rm "$volume" >/dev/null || echo "Remove incomplete volume $volume" >&2
  release_deploy_lock
}
trap cleanup EXIT
echo "Restoring to new volume $volume"
docker run --rm -v "$volume:/data" -v "$ARCHIVE_DIR:/backups:ro" \
  alpine:3.22 sh -ec 'tar -xzf "/backups/$1" -C /data; chmod -R go-rwx /data; chown -R 1000:1000 /data' sh "$ARCHIVE_NAME"
docker run --rm --user 1000:1000 -v "$volume:/data" node:22.24.0-bookworm-slim node -e '
  const { DatabaseSync } = require("node:sqlite")
  const { readFileSync, readdirSync } = require("node:fs")
  const { createHash } = require("node:crypto")
  for (const name of readdirSync("/data")) {
    if (!name.endsWith(".sqlite")) continue
    const db = new DatabaseSync("/data/" + name)
    const rows = db.prepare("PRAGMA integrity_check").all()
    if (rows.length !== 1 || rows[0].integrity_check !== "ok") throw Error("Integrity check failed for " + name)
    if (name.endsWith(".room.sqlite")) {
      for (const { hash } of db.prepare("SELECT DISTINCT hash FROM revisions").iterate()) {
        if (!/^[a-f0-9]{64}$/.test(hash)) throw Error("Invalid revision hash")
        const bytes = readFileSync("/data/bytes/" + hash)
        if (createHash("sha256").update(bytes).digest("hex") !== hash) throw Error("Invalid revision bytes")
      }
    }
    db.close()
  }
'
trap release_deploy_lock EXIT
echo "Set CLASSY_DATA_VOLUME=$volume in .env and run ./deploy.sh to use the restored data."
