# Classy Editor and Drive

## Build the Editor

If you used the earlier Swift Editor on macOS, save your edits and back up local files before replacing it. Let sync finish and choose **Disconnect folder…** for any connected folder. The new Editor stores its own server selection, local shortcuts and sync connections. Select your server again, reopen local files and connect an empty folder for sync.

Use the [repository toolchain](../../README.md) and run `pnpm install --frozen-lockfile` at the root. Build on the target platform with `pnpm build:desktop`. This compiles the same Tauri application and Rust sync helper on each OS. The bundled React editor handles local documents, startup and trusted dialogs offline. The sign-in controls appear immediately. The selected server supplies the working form and connected workspace.

| System | Build prerequisites | Output in `.output/` |
| --- | --- | --- |
| macOS 14+ | Xcode with Swift 6 | `Classy Editor.app` and `Classy Editor.zip` |
| Windows x64 | MSVC C++ build tools, WebView2 Runtime, NSIS 3 (`makensis` on PATH or `MAKENSIS` set to its executable) | `Classy-Editor-Windows-x86_64.exe` |
| Debian or Ubuntu | Rust build tools, WebKitGTK 4.1, GTK 3, D-Bus and dpkg | `Classy-Editor-Linux-x86_64.deb` or `Classy-Editor-Linux-arm64.deb` |

For a Debian build and headless tests, install the development packages first.

```sh
sudo apt-get install build-essential pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev libdbus-1-dev libxdo-dev libssl-dev xvfb dbus-x11 xauth desktop-file-utils
```

The first launch uses `https://app.classy.md`. To try your local server, run `pnpm local` and select **Classy Cloud (app.classy.md)** at the bottom of the window. Choose **Add server** and enter `http://127.0.0.1:3210`. You can also set `CLASSY_DEFAULT_SERVER` at build time. Saved selections take precedence. Choose **Open local files** during startup or sign-in to work offline. **Local files** in the workspace picker opens the same editor. The desktop app remembers the last workspace type. Shortcuts from a server-scoped installation need to be reopened once.

The server picker shows **Classy Cloud** beside `app.classy.md`. Add a custom address and optional name with **Add server**, then select **Save** and **Switch server**. The pencil changes a saved name on this device. In a connected workspace or **Local files**, select the server beside the user icon at the bottom of the sidebar. Disconnect all synced workspaces before changing servers. On Mac, **Classy Editor → Change Server…** opens the same picker. **Preferences…** (⌘,) opens Preferences and **About Classy Editor** shows the installed version and build date.

If the original account or server is unavailable, back up unsent edits before disconnecting. Open **Manage servers** and choose **Disconnect** under **File sync**. After a failed server disconnect, **Disconnect locally** offers a separate confirmation. Verify that the device disappears from the list and revoke the remaining grant in **Settings → Connections** when you regain access. A provider that fails to stop must stay registered for retry.

## Browser sign-in

If connecting takes more than half a second, **Connecting…** appears in the bottom-right corner. If you see **Couldn’t connect**, choose **Retry** in the same notification or select the server name at the bottom of the window to switch servers. The notification clears when the connection succeeds. Offline, timed-out and incompatible servers all show this message. To diagnose the response, run `node scripts/release/check-host.mjs http://127.0.0.1:3210`, substituting the server origin. The anonymous session endpoint must return JSON `null` and the sign-in options endpoint must return the enabled methods as JSON. A redirect to an HTML login page fails this check. Confirm that the server also serves the current web client.

Google and GitHub use the default browser. Install the package or run the macOS app bundle so the OS can route the callback to Classy. After approval, check that the browser shows **You’re signed in** and returns to the app. If prompted, allow the browser to open the app. If it stays on the confirmation page, select **Open Classy Editor** or **Open Classy Drive** within a minute. After that, restart sign-in from the app. Signing in by email stays in the app. Register [provider callbacks](local.md#google-and-github-sign-in) for each server. Keep provider secrets on that server.

## Connect a workspace

**Files created in a connected directory can become visible to workspace members.** Use a disposable workspace and one client per directory. [Local files](../features/workspaces.md#open-local-files-in-classy-editor) works independently of sync.

1. Sign in and select the workspace in **Settings**. Under **File sync**, choose **Sync this workspace…**. The workspace admin must allow sync.
2. Leave **Keep available offline** off to fetch contents on demand, or turn it on to download everything. On macOS the signed Finder provider controls placement. Windows and Linux use separate folders below the configured root, initially `~/Classy`. If on-demand storage is unavailable, enter a folder name or choose an empty directory for a full copy. Leave **Automatically publish new Markdown files** off to publish new notes manually in this mode.
3. Select **Start sync** and open the connected folder from the dialog. Edit an existing file and confirm that the change arrives in Classy. Check the other direction by editing the note on the web.
4. Use **Manage sync** for **Pause**, **Resume**, download settings or **Disconnect**. A download policy change keeps the same location. To replace a regular folder with an on-demand location, back up unsent edits, disconnect and set up the workspace again. The original regular folder stays on disk.

Linux requires a desktop Secret Service. Editor uses FUSE when `/dev/fuse` and `fusermount3` are available. Windows requires Cloud Files and an NTFS volume. Keep Editor running for automatic updates. Closing the window hides Editor on Mac and quits on Windows and Linux. Switching to Local files or signing out leaves sync running. Disconnect as the original owner to revoke the grant. Use **Settings → Connections → Synced devices** to revoke a lost computer’s access.

## Standalone Mac Drive

Run `pnpm build:drive` and open `.output/Classy Drive.app`. Sign in and connect one selection. Reopen Drive from the menu bar to check sync, review issues or disconnect. Its settings, local directories and Keychain entries are independent of Editor. Both Mac apps bundle the Python 3 CLI at `Contents/Resources/classy`. For other platforms see [Explorer](windows.md) and [the Linux service](drive.md#linux-service).

## Finder locations

Signed builds embed a replicated File Provider extension. New Editor connections share a single **Classy** location with a folder per workspace. Each folder has its own device, cache and download policy. Existing single-device domains and standalone Drive keep separate locations. Finder controls placement and eviction. An ad hoc build uses regular folders.

**Keep available offline** requests a full download of that workspace. Wait for Finder to finish before going offline. Switching it off allows eviction. In standalone Drive, pause before switching modes and resume afterwards. Quitting the host leaves Finder registered.

Before disconnecting, close documents and check for unsent changes. Removing one workspace waits for Finder to finish its pending writes. On last removal, Classy requests preservation of unsynced files and opens the recovery directory if macOS returns one.

Finder publishes new visible `.md` files and supported attachments to the selected workspace and syncs in-place edits to notes and attachments. Hidden files, symbolic links and reimports are excluded. Apps that require temporary file creation and renaming may fail to save. Add folders, move items and delete them through Classy. Manual recovery actions below apply only to **Local folder**.

## Headless Drive

Build with `cargo build --locked -p classy-sync`. Set `CLASSY_TREE_URL` to the Classy origin followed by `/api/sync`. Supply a folder device credential on standard input or through `CLASSY_TOKEN`. Run `target/debug/classy-sync /path/to/private-folder --watch` for a local folder. The `--drive` option is Linux-only. Omit all flags for a single local reconciliation. Set `CLASSY_PUBLISH_NEW=1` only for a directory dedicated to publishing Markdown and supported attachments. Set `CLASSY_PUBLISH_ATTACHMENTS=1` to publish only new attachments automatically. A device credential acts as the person who connected the folder. Use a separate [agent connection](../api/agent.md#local-agent-tools) for agent attribution.

## Add an attachment

Drive checks the same file types, sizes and workspace settings as web uploads. For example, a PNG can sync while a ZIP stays on this computer. Add the file beside your Markdown note and use its relative path. Create any new folders in Classy first.

In Editor, check folder status under **Settings → [workspace] → File sync → Manage sync**. In standalone Mac Drive, choose **View issues** and **Show in Finder**. Fix the problem and retry. Changing an extension alone does not convert the contents.

In **Local folder**, the first attachment scan leaves pre-existing files local. To publish one, move it out, sync once, then move it back. A remote deletion or rename does not automatically republish the old local path.

## Edit an attachment

Save in the original format and location. Classy compares SHA-256 hashes, including for edits that keep the same file size. A missing attachment downloads again.

In **Local folder**, each routine replacement keeps one previous copy in `.classy/original-asset-<id>` for an attachment or `.classy/note-<id>/original-note.md` for a note. Conflict and recovery copies use separate names. Check `.classy/remote-*` for the server copy of an attachment in conflict. Back up the folder before clearing old copies.

## Publish a new note

Save a UTF-8 `.md` file in the sync root or a folder already present in Classy. In Editor, select **Publish new note…** beside the connected folder. In standalone Mac Drive, choose **Publish new Markdown file…**. Select the file. The filename supplies the initial title. The sync limit is 128,000 UTF-16 code units. Hidden files, symlinks, duplicate titles and unsupported names are rejected.

The helper stages one publication at a time in `.classy/publishing.json`. If a response is lost, use **Sync now** to retry the original operation. A newer local edit is reconciled against the acknowledged version. If the server also changed, inspect both copies before continuing. Keep the sync folder private and leave the journal intact.

## Recovery

If a volume is missing, reconnect it at the original location. A missing file never authorizes server deletion. Keep backups and preserve the journal and recovery copies in `.classy`.

In Editor, open **Settings → [workspace] → File sync → Manage sync**. Choose **Restore local copy** for a missing note. For a conflict, compare both paths before editing the local copy and choosing **Publish local copy**. For attachments, you can also choose **Use server copy**. A change to either version invalidates the decision. In standalone Mac Drive, start with **Review sync issue**.

## Verification and distribution

Run `pnpm build` and `pnpm test:desktop` on the target OS. On headless Linux, run `xvfb-run -a dbus-run-session -- pnpm test:desktop`. Run `cargo test --locked --manifest-path apps/desktop/tauri/Cargo.toml` for the Rust tests. See [test coverage](testing.md#desktop-local-files).

Before distribution, install on a clean machine. Test **Open With** while quit, signed out and already editing. On Mac, select a file and a folder together with **Open…** and check that both appear in the sidebar. On Windows and Linux, try both pickers separately. Verify the Terms of Service and Privacy Policy links open in the default browser and leave sign-in visible.

Use **New note** offline and enter `# Project plan`. Check that the first save suggests `Project plan.md`. Cancel and check that the draft stays open. Save it with a different name inside an open folder, change the heading and check that the second save uses the same path. Test creating a subfolder, saving on close, both Markdown modes, drop targets, disk conflicts, restored shortcuts, unsaved quit prompts, file associations and the existing default editor. See [local files](../features/workspaces.md#open-local-files-in-classy-editor).

Verify real Google and GitHub consent with standalone Drive also installed. Cancel in Editor and retry. An older callback must not finish the new attempt. Switch hosts, disconnect the network and check recovery. Choose a theme opposite to the OS and sign out. Verify that the theme persists and **Back** cannot reopen the workspace. Test Drive credentials and restart with a dedicated folder.

Run `bash scripts/test/desktop.sh --drive-only` to test content policies, cross-workspace ID collisions, paused listings, isolated removal, item capabilities, folder enumeration, change anchors and unsigned preflight. It also typechecks the extension and compiles the Swift lifecycle harness. The [Drive recovery tests](testing.md#shared-document-and-sync) run the CLI and the Swift provider bridge against a disposable local Node server. The harness substitutes temporary registration and issue storage, so it never registers a Finder drive or accesses Keychain.

On a signed Mac build verify Finder enumeration, editing, offline downloads, pause, resume and disconnect. After building standalone Drive, `bash scripts/test/desktop.sh` also exercises its WebKit login, Keychain and helper against temporary accounts.

Run `bash scripts/test/mac-storage.sh` on macOS after building the app. It creates a random test account in Keychain for a single save, read and delete cycle. It mounts a temporary 16 MiB HFS+ disk image, verifies that permission denial and a full volume preserve local bytes, retries both transfers, then ejects and removes the image. The helper contacts a loopback test server only.

The default build uses an ad hoc signature for local testing. Do not distribute it. Run `bash scripts/test/desktop-release.sh` to test packaging and rejection paths with simulated signing and Apple services.

## Signed releases and manual updates

For a GitHub release, follow [Sign locally](releases.md#sign-locally) to sign the tested binaries using the account in Xcode. The commands below build individual apps with a notarytool profile.

Increment the integer `CFBundleVersion` and set the release version in `apps/desktop/macos/Info.plist`. Keep the version aligned with `apps/desktop/tauri/tauri.conf.json`, Cargo and `package.json`. Use a clean checkout on each target architecture. Configure a [notarytool Keychain profile](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow) and install the Developer ID Application certificate and private key. Provide separate Developer ID provisioning profiles for the app (`app.classy.desktop`) and extension (`app.classy.desktop.drive`). Authorize the same app group and Keychain access group `TEAMID.app.classy.desktop.drive` for both. Set `CLASSY_TEAM_ID` when calling a build script directly. The release script derives this from the signing identity.

For standalone Drive, use `app.classy.drive` and `app.classy.drive.drive` with group `TEAMID.app.classy.drive.drive`. Use `pnpm release:drive` with those profiles. For standalone verification set `CLASSY_PRODUCT=drive` and pass the Classy Drive app paths to the verification script.

The following command submits the signed ZIP to Apple. It does not publish the release.

```sh
CLASSY_APP_PROFILE=/path/to/host.provisionprofile \
CLASSY_PROVIDER_PROFILE=/path/to/drive.provisionprofile \
CLASSY_SIGN_IDENTITY='Developer ID Application: Name (ABCDE12345)' \
CLASSY_NOTARY_PROFILE=classy pnpm release:desktop
```

The release command staples the accepted ticket, checks the extracted ZIP with Gatekeeper and prints the SHA-256 digest. It refuses to overwrite a versioned archive in `.output`.

For a manual upgrade, unpack the new ZIP into a separate directory. From a trusted Classy checkout, use the publisher’s independently verified team ID in place of the example. Omit the last argument for a fresh installation.

```sh
bash apps/desktop/macos/verify.sh "$HOME/Downloads/Classy Editor.app" ABCDE12345 "/Applications/Classy Editor.app"
```

Proceed only if verification succeeds. It checks app, provider and helper signatures, the app identifier, the ticket and Gatekeeper assessment, and requires a higher build for upgrades. Let sync finish, quit Classy from its menu and replace the installed app in Finder. Keep the prior app and a backup of the sync folder until sign-in, Keychain access and sync have been verified. Test the downloaded archive on a clean Mac before distribution.
