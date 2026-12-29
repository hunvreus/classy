<p align="center">
  <img src="public/assets/logo.svg" width="80" height="80" alt="">
</p>

<h1 align="center">Classy</h1>

<p align="center">
  A shared Markdown workspace for teams and AI agents.<br>
  Edit notes together in real time, sync folders to your computer, and connect agents over MCP or the API.
</p>

<p align="center">
  <a href="#run-locally">Run locally</a> ·
  <a href="docs/development/deployment.md">Self-host</a> ·
  <a href="docs/api/agent.md#local-agent-tools">Connect an agent</a> ·
  <a href="https://classy.md/docs/">User guide</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/classy-dark.webp">
  <img alt="Two people editing a Kyoto travel guide in Classy, with a shared selection, a photo, a link and a checklist." src="docs/assets/classy-light.webp">
</picture>

## Run locally

Use Node.js 22.24.0 and pnpm 10.17.1. From the repository root, install the dependencies.

```sh
corepack enable
pnpm install --frozen-lockfile
```

Configure at least one sign-in method in `.env.local`. For example, register a GitHub OAuth app with the callback `http://127.0.0.1:3210/api/auth/callback/github` and set its credentials in that file.

```dotenv
GITHUB_CLIENT_ID=your-client-id
GITHUB_CLIENT_SECRET=your-client-secret
```

You can also use [Google](docs/development/local.md#google-and-github-sign-in) or [email codes](docs/development/local.md#email-sign-in). Email sign-in sends real messages, so use an address you control. Start the development server with the following command.

```sh
pnpm local
```

Open [127.0.0.1:3210](http://127.0.0.1:3210), sign in and select **New note**. Your workspace persists in `.data/local`. See [local development](docs/development/local.md) for ports, backups and offline testing.

## Products and builds

Install the [agent CLI](apps/cli/README.md) from npm with `npm install --global classy-cli`, then run `classy-agent help`.

These commands build from source. For a server, configure [sign-in, secrets and storage](docs/development/sqlite.md#setup) before starting it. Back up an existing installation before [applying migrations](docs/development/migrations.md).

| Product | Platform | Command |
| --- | --- | --- |
| [Web app and server](docs/development/sqlite.md) | Node.js and SQLite | `pnpm build && pnpm start` |
| [Docker image](docs/development/deployment.md) | Linux | `docker build -t classy .` |
| [Worker dry run](docs/development/worker.md) | Cloudflare, experimental | `pnpm build && pnpm build:worker` |
| [Editor with Drive](docs/development/desktop.md) | macOS 14+, Windows x64, Linux (Debian) | `pnpm build:desktop` |
| [Standalone Drive](docs/development/desktop.md) | macOS 14+, preview | `pnpm build:drive` |
| [Drive for Explorer](docs/development/windows.md) | Windows, preview | `./apps/desktop/windows/build.ps1` |
| [Drive service](docs/development/drive.md#linux-service) | Linux, preview | `bash scripts/release/linux.sh` |
| [Drive CLI](docs/development/drive.md#standalone-cli) | macOS and Linux | `pnpm build:cli` |
| [Agent CLI](apps/cli/README.md) | Node.js | `node apps/cli/cli/classy-agent.mjs help` |

## Development

| Task | Command |
| --- | --- |
| Check types and unused code | `pnpm typecheck && pnpm typecheck:worker && pnpm check:unused` |
| Run unit tests | `pnpm test` |
| Test SQLite and the D1 adapter | `pnpm test:sqlite && pnpm test:d1` |
| Test Drive and both server runtimes | `pnpm build && pnpm test:drive` |

See the [testing guide](docs/development/testing.md) for prerequisites, [engineering docs](docs/index.md) for architecture and operations, and [release guide](docs/development/releases.md) for packaging and verification.

[Contribute](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [MIT license](LICENSE)
