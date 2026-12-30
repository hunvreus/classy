# Prepare a release

Start with a clean checkout. Verify that it contains the initial SQL and subsequent migrations, all platform lockfiles, licenses and build scripts. For a previously private project, review the current files, package contents and Git history separately. Use a new repository with a reviewed initial commit if old commits contain private material. Keep backups and old Git history private.

## Choose what to ship

The GitHub release workflow packages the standard server and clients. A browser deployment has its own [deployment procedure](deployment.md) and needs no release tag. The [Worker build](worker.md) is a dry run. It neither applies remote migrations nor publishes an app.

Set the repository variable `CLASSY_RELEASE_SCOPE` before creating the tag.

| Value | Draft assets, plus `SHA256SUMS` |
| --- | --- |
| `core` | Drive CLI for Linux x86-64 and macOS arm64, agent CLI npm tarball |
| `full` or unset | Everything in core, signed and notarized macOS arm64 Editor and Drive, unsigned Windows x86-64 and Linux x86-64 Editor and Drive packages |

Both modes test the standard server, Worker build, sync engine and desktop code. Both upload the tested standard Linux x86-64 image to `ghcr.io/<owner>/<repository>:<version>` after approval. Live deployments and [npm releases](#publish-the-agent-cli-to-npm) are separate.

## Before tagging

1. Push the reviewed commit to `main`. The [Verify workflow](../../.github/workflows/verify.yml) runs the [test suite](testing.md) and retains the packages for seven days. Start the standard build with `CLASSY_DEPLOYMENT` unset. Review the [changelog](../../CHANGELOG.md) and release notes, including supported architectures and limits.
2. Match the root package version, Tauri version and Mac `CFBundleShortVersionString` to the tag without its `v`. For a full release, set `CFBundleVersion` above the build numbers in all earlier release tags in the current history. Run `python3 scripts/release/version.py "v$(node -p "require('./package.json').version")" full` in a full checkout to check this before tagging. The [agent CLI](../../apps/cli/README.md) has an independent version. Inspect `npm pack ./apps/cli --dry-run`.
3. Restrict release tags and configure required reviewers and tag restrictions for the GitHub environment `release`. Verify that the workflow can write packages. For local signing, this approval authorizes both the image and publication of the desktop release as latest.
4. For a full release, follow the signing and app checks below. For a web launch, build the website in `../classy-website` with `CLASSY_WEB_ONLY=1` set for `pnpm build`, `pnpm test` and `pnpm test:browser`. After making the source public, use the website's pending settings to announce pricing and link to build instructions until downloads and checkout are ready.
5. Confirm the exact commit, tag, repository and registry target with the owner. Pushing a `v*` tag runs **Release**. Manual dispatch also requires a tag. A failed full release must be investigated before retrying.

## Sign and check desktop apps

Both signing modes require [Developer ID profiles](desktop.md#signed-releases-and-manual-updates) for the two apps and their Finder extensions.

### Sign locally

Use this path for the Classy full release. Set `CLASSY_RELEASE_SCOPE=full` and `CLASSY_MAC_SIGNING=local` in the repository variables. Keep the Developer ID key in Keychain. GitHub needs no Apple secrets.

On an Apple silicon Mac, install Python 3.11+, the repository toolchain, Xcode and GitHub CLI. Sign in to Xcode and `gh` with the release accounts. Install all four Developer ID profiles in Xcode. To use a different profile folder, set `CLASSY_PROFILES`. If you have several Developer ID identities, set `CLASSY_SIGN_IDENTITY` to the full certificate name.

From a clean checkout of the approved `main` commit, run this command. Use `--repo owner/repo` for a fork. Append `--check` to validate the configuration and completed build without signing, tagging or uploading.

```sh
pnpm release:prepare "v$(node -p "require('./package.json').version")"
```

The command waits for Verify and checks the artifact hashes. It signs the two Mac apps and their helpers, submits them to Apple through Xcode, then checks Gatekeeper and stapled tickets on the extracted ZIPs. The protected tag records the Verify run ID and the digests of the checksum manifest and container artifact. The command pushes the tag and uploads the draft.

**Wait for “Draft verified” before approving Release.** Review the draft notes and the run linked in the preflight summary. Check fresh installs, upgrades, Finder integration, sign-in and recovery on native systems. Approve the `release` environment once. Actions compares every file with the pinned checksums, verifies the original CI packages again, pushes the container and publishes the draft as latest. It downloads and checks every public asset.

#### Recover from interruptions

- If GitHub cannot assign a Mac runner, [Retry unassigned Mac](../../.github/workflows/retry-macos.yml) can requeue just that job, up to five total Verify attempts. It requires the current `main` push, all four other jobs passing, zero Mac steps and GitHub's runner allocation error. It ignores pull requests, tag builds, manual cancellations and test failures. Check the original Verify run for the result. If capacity is still unavailable, wait and rerun only the canceled Mac job there. Signing still requires every job and package from the same successful run.
- If Verify packages expire before tagging, rerun all Verify jobs for that exact commit. Preparation uses the newest unexpired upload of each package. After tagging, keep the original artifacts. If they expire before publication, prepare a new patch release instead of replacing the tag.
- Run the same preparation command again to resume a submitted notarization or partial draft upload. It waits up to 20 minutes for a pending Apple result. Keep `.output/releases` until publication. An unconfirmed Apple upload needs inspection in Xcode before another submission. A different tag manifest or changed draft file stops the command.
- The image push and the registry check each try up to three times. If publishing fails before the release becomes public, resolve the error and rerun only the failed job. Leave the protected tag intact.
- If only the public checks failed, inspect the latest release and run the following read-only check with the released version.

```sh
GITHUB_REPOSITORY=hunvreus/classy GITHUB_REF_NAME="v$(node -p "require('./package.json').version")" python3 -B scripts/release/publish.py --check
```

### Sign in GitHub Actions

Leave `CLASSY_MAC_SIGNING` unset or set it to `actions`.

1. Configure the protected `apple-signing` environment for release tags on GitHub-hosted macOS runners. Follow [Mac identities and profiles](desktop.md#signed-releases-and-manual-updates). Set `CLASSY_SIGN_IDENTITY`, `P12_PASSWORD`, `NOTARY_KEY_ID` and `NOTARY_ISSUER`. Store the Developer ID certificate with its private key as base64 `DEVELOPER_ID_P12` and the App Store Connect team key as base64 `NOTARY_KEY`.
2. Store four matching base64 provisioning profiles as `EDITOR_APP_PROFILE`, `EDITOR_PROVIDER_PROFILE`, `DRIVE_APP_PROFILE` and `DRIVE_PROVIDER_PROFILE`. Keep credentials out of repository files and pull requests.
3. Run `node scripts/release/check-host.mjs`. The public app at `https://app.classy.md` must return JSON `null` for an anonymous session and at least one enabled sign-in method without redirects. Test sign-in, callbacks and sync against this same version.
4. After verification, approve the two signing jobs. They submit each app to Apple for notarization, staple the ticket and validate the extracted app. Test fresh installation, Finder access, a manual upgrade and recovery on a clean Mac. Check [Windows Explorer](windows.md) and the [Linux service](drive.md#linux-service) on native hosts.

## Core releases and signing in Actions

Approve the `release` job only after reviewing the scope and build evidence. These modes run Verify on the tag, create a draft and push the standard container. Publication remains manual. If the registry push fails after draft creation, inspect the draft and registry before retrying. A duplicate draft will fail.

Download all the draft assets into an empty directory. Verify `sha256sum -c SHA256SUMS` on Linux or `shasum -a 256 -c SHA256SUMS` on macOS. Review the notes, test the extracted CLIs and check the registry visibility and image digest. The package list and filenames come from [assets.py](../../scripts/release/assets.py).

Publish the approved release, then verify anonymous access to the repository, release files and image. Point the website only at URLs that download the expected archives. Deploy the [standard Node](deployment.md) image with its matching migrations and runtime configuration as a separate operation.

## Publish the agent CLI to npm

The [Publish agent CLI workflow](../../.github/workflows/npm.yml) runs on demand. The CLI version is independent of the app version. The npm package installs `classy-agent`. The platform-specific `classy-cli-*.tar.gz` archives ship the Drive command `classy`.

**One-time setup.** In `hunvreus/classy`, restrict the [GitHub environment](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) named `npm` to the `main` branch only. Once the workflow is on `main`, configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for `classy-cli`. Choose GitHub Actions, owner `hunvreus`, repository `classy`, workflow `npm.yml` and environment `npm`. Enable direct publishing and leave separate dist-tag management disabled. The publish job uses short-lived credentials and needs no npm token in GitHub Secrets.

1. Set a new stable version in `apps/cli/package.json`. Run `node --test apps/cli/test/*.mjs` and `node scripts/test/agent-package.mjs .output` on macOS or Linux. Review the packaged files and push the approved changes to `main`.
2. After Verify passes, confirm the release commit is still at the tip of `main`. In **Actions → Publish agent CLI → Run workflow**, select `main` and enter the exact CLI version without a leading `v`. **This publishes publicly.** The workflow checks the version, tests a clean global install and dry-runs publication. A separate job publishes the tested archive with provenance.
3. Check the [npm package](https://www.npmjs.com/package/classy-cli) and run `npm view classy-cli@latest version dist.integrity`. The workflow compares the public integrity value with the archive. If verification times out, check npm processing before retrying. A published version cannot be reused.
