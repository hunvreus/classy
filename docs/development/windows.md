# Classy Drive for Windows

This developer preview uses Windows Cloud Files on a local NTFS volume. It presents remote files in Explorer and saves new Markdown notes, supported attachments and in-place edits through the same device protocol as the other providers. Use a disposable workspace for validation. Windows runtime testing is outstanding.

## Editor connections

The Editor installer includes `classy-drive.exe` and `classy-sync.exe`. [Connect a workspace](desktop.md#connect-a-workspace) on a local NTFS volume. Editor supervises a separate Cloud Files process for each connection, sends its token and policy updates through stdin and closes the pipe to pause. Its registration and cache are separate from the standalone tray. Switching **Keep available offline** off releases pins created by the workspace policy and preserves existing Explorer pins.

## Build and run

Use a Windows host with the Rust MSVC toolchain, Windows SDK and Visual Studio C++ build tools. Run `./apps/desktop/windows/build.ps1` in PowerShell from the repository root. Extract `.output/Classy Drive-Windows.zip` into a private folder and keep all three executables together. Open **Classy Drive.exe**. Enter the server origin and a device label. In the browser choose **Connections → Synced devices → Add device**, select a workspace and paste the token into Drive. The tray stores the server address, device label and offline preference in your user registry.

Pause from the tray before switching storage modes or disconnecting. Resume to apply the new mode. Returning to on demand stops requesting full downloads. Use Explorer to free space on pinned files. Back up unsent edits before disconnecting and revoke the device in Connections.

For command-line testing without the tray, run the following commands from the repository root.

```powershell
cargo build --locked --release -p classy-sync
cargo build --locked --release --manifest-path apps/desktop/windows/Cargo.toml
Copy-Item apps/desktop/windows/target/release/classy-drive.exe target/release/
./target/release/classy-drive.exe https://classy.example laptop
```

Replace the origin with your Classy server and choose a unique device label of up to 40 ASCII letters, numbers or dashes. In **Connections → Synced devices**, add a device and paste its token at the hidden prompt. Windows Credential Manager stores the token. Keep the two executables together in a trusted folder. Each helper request passes the token on standard input.

- Explorer shows placeholders under `%USERPROFILE%\Classy-laptop`. Opening a file fetches its contents. Private device metadata and temporary transfers live under `%LOCALAPPDATA%\Classy\laptop`.
- Append `--offline` to pin and fetch every file. Wait for Explorer to show all files as available locally before disconnecting. Without that flag, individual pin choices persist. Use **Free up space** to release clean file contents.
- Keep the provider running. Ctrl+C stops it. Restart with the same origin and label to resume. Check pending writes in the web app before disconnecting the device.
- To remove a device, back up pending edits, stop the provider, then run the same command with `--disconnect`. Windows can remove placeholders and keep downloaded copies. Revoke the device in Connections. Review and remove remaining local data separately.

## Verification

Run the shared engine tests on Windows to check interrupted writes, file replacement and retries on NTFS. The Windows app tests cover tree validation, collision handling and refresh selection.

```powershell
cargo test --locked --release -p classy-sync --lib
cargo test --locked --manifest-path apps/desktop/windows/Cargo.toml
cargo check --locked --manifest-path apps/desktop/windows/Cargo.toml --target x86_64-pc-windows-msvc
```

In Explorer, verify metadata-only listing, opening a single file, creating a Markdown file, saving a note in place, authorship in the web app, concurrent edits, offline edits and reconnection. Test pinning, release, restart and device revocation. Check that a failed upload leaves the edited file intact. Test creating a note offline and editing it before reconnection. Confirm exactly one remote note with its latest contents. If a name conflict occurs, back up the pending note and rename the colliding item in Classy.

To check a temporary policy suspension, pause access to the workspace on a test account and refresh. Confirm Explorer stops listing inaccessible entries. Restore access and verify a pending write still uses the revision it was edited from. A revoked device needs a new connection.

## Limits

- New UTF-8 Markdown files and supported attachments upload in the root or an existing workspace folder. Names beginning with a dot or tilde, hidden files, temporary files, and hard links are excluded. New folders stay local. A rejected file stays on disk. Open **View issues** from the tray to see the file, location and reason. Choose **Show in Explorer** or correct the problem and choose **Retry**. Cloud Files rejects placeholder moves and deletions. Editors that replace files on save can fail or leave an untracked local file. Remote moves and deletions can leave old local entries. The provider skips unsupported Windows names, case collisions and their descendants. Rename them in the web app.
- The provider refreshes metadata on server notifications, with a safety check every 15 minutes and a 30-second fallback when disconnected. Opening a file can download the whole file. Uploading creates a temporary snapshot, so leave space for it. Offline prefetch can delay writes. A file locked by an editor retries on the next successful refresh. This build has no installer, automatic startup or conflict resolution UI.
