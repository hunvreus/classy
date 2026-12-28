# Prepare a release

Start with a clean checkout. Verify that it contains the initial SQL and subsequent migrations, all platform lockfiles, licenses and build scripts. For a previously private project, review the current files, package contents and Git history separately. Use a new repository with a reviewed initial commit if old commits contain private material. Keep backups and old Git history private.

## Choose what to ship

The GitHub release workflow packages the standard server and clients. A browser deployment has its own [deployment procedure](deployment.md) and needs no release tag. The [Worker build](worker.md) is a dry run. It neither applies remote migrations nor publishes an app.

Set the repository variable `CLASSY_RELEASE_SCOPE` before creating the tag.

| Value | Draft assets, plus `SHA256SUMS` |
| --- | --- |
| `core` | Drive CLI for Linux x86-64 and macOS arm64, agent CLI npm tarball |
| `full` or unset | Everything in core, signed and notarized macOS arm64 Editor and Drive, unsigned Windows x86-64 and Linux x86-64 Editor and Drive packages |

Both modes test the standard server, Worker build, sync engine and desktop code. Both upload the tested standard Linux x86-64 image to `ghcr.io/<owner>/<repository>:<version>` after approval. Neither mode deploys the live service or publishes to npm.

## Before tagging

1. Run the [test suite](testing.md) on the intended commit and confirm that every job in the [Verify workflow](../../.github/workflows/verify.yml) passes. Start the standard build with `CLASSY_DEPLOYMENT` unset. Review the [changelog](../../CHANGELOG.md) and release notes, including supported architectures and limits.
2. Match the root package version, Tauri version and Mac `CFBundleShortVersionString` to the tag without its `v`. For a full release, set `CFBundleVersion` above the build numbers in all earlier release tags in the current history. Run `python3 scripts/release/version.py "v$(node -p "require('./package.json').version")" full` in a full checkout to check this before tagging. The [agent CLI](../../apps/cli/README.md) has an independent version. Inspect `npm pack ./apps/cli --dry-run`.
3. Restrict release tags and configure required reviewers and tag restrictions for the GitHub environment `release`. Verify that the workflow can write packages. Approving this job can make the image available while the GitHub release is still a draft.
4. For a full release, follow the signing and app checks below. For a web launch, build the website in `../classy-website` with `CLASSY_WEB_ONLY=1` set for `pnpm build`, `pnpm test` and `pnpm test:browser`. After making the source public, use the website's pending settings to announce pricing and link to build instructions until downloads and checkout are ready.
5. Confirm the exact commit, tag, repository and registry target with the owner. Pushing a `v*` tag runs **Release**. Manual dispatch also requires a tag. A failed full release must be investigated before retrying.

## Sign and check desktop apps

Choose where to sign before tagging. Both options use the same [Developer ID profiles and notarization checks](desktop.md#signed-releases-and-manual-updates).

### Sign locally

1. Set the repository variable `CLASSY_MAC_SIGNING=local`. Keep the signing identities, provisioning profiles and notary credentials on the Mac.
2. Check out the exact tag on an Apple silicon Mac, install the locked dependencies and run `node scripts/release/check-host.mjs`. Run `pnpm release:desktop` and `pnpm release:drive` with each product’s matching profiles. Check both extracted apps with `apps/desktop/macos/verify.sh` and the expected team ID.
3. Wait for the tag’s **Verify** jobs to pass. Download the artifacts from that run into an empty directory. Replace `RUN_ID` with the release run ID. Add the two original versioned ZIPs to `artifacts/` and keep `container.gz` there.

   ```sh
   mkdir artifacts
   for name in release-image release-linux release-linux-editor release-unix release-windows; do
     gh run download RUN_ID --name "$name" --dir artifacts
   done
   ```

4. Run `python3 -B scripts/release/assets.py full`, then `(cd assets && shasum -a 256 -c SHA256SUMS)`. Create an unpublished draft with `gh release create TAG --verify-tag --draft --generate-notes assets/*`. Replace `TAG` with the exact tag.
5. Verify the downloaded draft’s signatures, notarization and checksums before approving the protected `release` job. It compares the draft against the same run’s Linux, Windows and CLI artifacts and recomputes the checksums including the Mac archives. The local signer is responsible for authenticating the two Mac binaries.

### Sign in GitHub Actions

Leave `CLASSY_MAC_SIGNING` unset or set it to `actions`.

1. Configure the protected `apple-signing` environment for release tags on GitHub-hosted macOS runners. Follow [Mac identities and profiles](desktop.md#signed-releases-and-manual-updates). Set `CLASSY_SIGN_IDENTITY`, `P12_PASSWORD`, `NOTARY_KEY_ID` and `NOTARY_ISSUER`. Store the Developer ID certificate with its private key as base64 `DEVELOPER_ID_P12` and the App Store Connect team key as base64 `NOTARY_KEY`.
2. Store four matching base64 provisioning profiles as `EDITOR_APP_PROFILE`, `EDITOR_PROVIDER_PROFILE`, `DRIVE_APP_PROFILE` and `DRIVE_PROVIDER_PROFILE`. Keep credentials out of repository files and pull requests.
3. Run `node scripts/release/check-host.mjs`. The public app at `https://app.classy.md` must return JSON `null` for an anonymous session and at least one enabled sign-in method without redirects. Test sign-in, callbacks and sync against this same version.
4. After verification, approve the two signing jobs. They submit each app to Apple for notarization, staple the ticket and validate the extracted app. Test fresh installation, Finder access, a manual upgrade and recovery on a clean Mac. Check [Windows Explorer](windows.md) and the [Linux service](drive.md#linux-service) on native hosts.

## Verify the draft

Approve the `release` job only after reviewing the scope and build evidence. It checks the tag and the exact package set, verifies the local draft or creates one for CI signing, then pushes the standard container. If the registry push fails after draft creation, inspect the draft and registry before retrying. A duplicate draft will fail.

Download all the draft assets into an empty directory. Verify `sha256sum -c SHA256SUMS` on Linux or `shasum -a 256 -c SHA256SUMS` on macOS. Review the notes, test the extracted CLIs and check the registry visibility and image digest. The package list and filenames come from [assets.py](../../scripts/release/assets.py).

Publish the approved release, then verify anonymous access to the repository, release files and image. Point the website only at URLs that download the expected archives. Deploy the [standard Node](deployment.md) image with its matching migrations and runtime configuration as a separate operation.
