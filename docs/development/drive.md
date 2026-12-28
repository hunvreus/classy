# Set up Drive on Linux and macOS

For Editor, [connect a workspace](desktop.md#connect-a-workspace). Editor supervises one FUSE helper per workspace. It passes the device token through stdin and keeps unsent edits in a private cache. Pausing unmounts that workspace. Disconnect requires pending edits to sync first. Switching download policy keeps the mount and cache. Editor leaves the standalone service’s active device marker unchanged.

To verify Editor's Linux mount protocol, install FUSE 3 and run `cargo build --locked -p classy-sync` followed by `python3 scripts/test/drive-mount.py target/debug/classy-sync` as a user with access to `/dev/fuse`. The test mounts two temporary directories against a local server, counts content requests and checks policy changes and shutdown.

For standalone Drive, use a device token from **Settings → Connections → Synced devices**. For API edits, use the [agent CLI](../api/agent.md#agent-cli) with an API key.

Keep Drive running to receive server changes. The tray, menu bar, Linux service and `sync --watch` use the same notifications. Allow WebSocket upgrades on `/api/sync/watch` through your reverse proxy. Drive checks for missed changes every 15 minutes while connected and every 30 seconds when notifications are unavailable. Local saves can still upload over HTTP. If an upload needs your input, resolve the issue or choose Retry. A connected watcher waits for an event or the regular safety check instead of repeatedly polling the same conflict.

If the synced folder is in Trash, restore it in Classy to resume syncing. A workspace policy can temporarily block sync (HTTP 403). A missing or revoked device token returns HTTP 401. If device access was revoked, create a new connection. Keep local changes until you verify they reached the server.

## Linux service

Install Python 3.9+, FUSE 3 and a systemd user manager with credential support. From an extracted Linux Drive archive, run `bash install.sh`. To build from a checkout, install Rust and run `bash apps/desktop/linux/install.sh` instead. Ensure `~/.local/bin` is on your PATH. For a headless host that should run Drive across logouts and at boot, enable lingering with `loginctl enable-linger "$USER"`.

To upgrade, close files on the mount and rerun the installer from the new archive. The installer restarts a running service and leaves a paused service stopped. Check `systemctl --user status classy-drive.service`.

Run `classy-drive setup` with an empty private `~/Classy` directory or let Drive create it. Open the printed URL on any device, choose **Synced devices → Add device**, select the workspace, then enter the token at the hidden prompt. The service reads the origin and token from a private file at `~/.config/classy-drive/device`. Protect this file and the cache in `~/.classy-drive`.

- Check `classy-drive status` or `journalctl --user -u classy-drive`.
- Run `classy-drive pause`, then `classy-drive offline` or `classy-drive on-demand` and `classy-drive resume`. On demand is the default. Wait for downloads to finish before going offline.
- Back up unsent edits before `classy-drive disconnect`. This removes local credentials. Revoke the device separately in Connections. Cache files remain on disk and a new registration cannot resume those pending changes.

For a desktop menu install GTK 3, PyGObject, AyatanaAppIndicator3 and xdg-utils. Run `classy-drive tray` or open **Classy Drive** from the application launcher. The service continues when the menu closes. Use only one provider per folder.

When testing recovery, interrupt a new note upload after server acceptance and restart the helper. Verify that the same note ID appears only once. Rename an attachment on the server while a local edit is pending. The edited bytes must remain available at the updated path or in conflict recovery. Check both the folder and the server before discarding a recovery copy.

## Standalone CLI

Use FUSE on Linux for on-demand access. See [Finder](desktop.md) and [Explorer](windows.md) for native providers. Use Python 3 with keyring, a system credential store and Rust. Start with a new or empty private directory.

```sh
cargo build --release --locked -p classy-sync
export CLASSY_URL=https://classy.example
bin/classy login
bin/classy drive ~/Classy
```

In Connections, choose **Synced devices → Add device**. Paste the device token at the prompt or inject `CLASSY_SYNC_TOKEN` on a headless host. The launcher passes the credential to the sync process through stdin. Close files and press Ctrl+C to stop. Restart with `bin/classy drive ~/Classy --offline` to pin the entire grant. Wait for `synced` before disconnecting the network. Restart without that flag to permit eviction. To remove a stored credential, run `bin/classy logout` and revoke the device in Connections.

The preview edits existing files and accepts same-directory temporary saves with a leading dot or a .tmp or ~ suffix. Linux can create Markdown files while connected. New attachments upload after the last writer closes the file. Use the web app for moves, deletions and new folders.

Drive uses the web upload restrictions. A rejected attachment stays local. Check **View issues** in the tray or run `classy-drive status` for the local path and reason. Choose **Show local copy** to find the cached bytes. Correct the problem and choose **Retry** or run `classy-drive retry`. Unsent edits live under `~/.classy-drive` in a private directory per server and credential.

For a conflict on Linux, run `classy-drive status` to find both copies and the receipt. Compare the files and save your reviewed content. Pause the service before starting the standalone CLI with the same folder and device. For notes, pass `--resolve CONFLICT:REVISION` using the exact reported pair. For attachments, prefix the receipt with `publish:` or `download:`. Verify the result in Classy before stopping the CLI and resuming the service. A subsequent server edit requires another review.

To package the Unix CLI on its target host, run `pnpm build:cli`. Extract the archive from `.output` and keep `classy` beside `classy-sync`. The launcher requires Python 3. Use a system keyring with Python keyring for interactive login or inject the device token for headless use. A locally built archive is for testing.

Stop the local watcher before a one-time action. Use `classy sync ~/ClassyOffline --publish ~/ClassyOffline/New.md` to publish a single new note. For a missing note, pass `--restore ID:REVISION` from the missing-file report. For a conflict, compare both copies, save your reviewed content, then pass `--resolve ID:REVISION` using the conflict receipt. For attachments prefix the reported receipt with `publish:` to keep the local copy or `download:` to keep the server copy. Restart the watcher after the action.

If a save loses its confirmation, leave the hidden `.classy` folder intact and retry the sync. A note conflict can mean the server merged another edit before you saved again. Compare the two reported paths before resolving it. If a rename is blocked, move the unrelated destination file aside and retry. Check that the note appears once under its new name.

For an explicit full local copy without FUSE use `bin/classy sync ~/ClassyOffline --watch` with the same Drive credential. Keep this folder separate from the virtual drive. The first scan leaves existing attachments local. Subsequent scans publish new supported attachments automatically in the synced root and existing workspace folders.
