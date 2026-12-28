# Contribute to Classy

Start with the [local setup](docs/development/local.md) and [architecture](ARCHITECTURE.md). Use the Node version in `.node-version` and the pnpm version in `package.json`. Run `corepack enable` and `pnpm install --frozen-lockfile` from the repository root.

## Make a change

1. Use a branch and reproduce the issue with test data. Keep credentials, local databases and signing profiles out of Git.
2. Follow the [project conventions](AGENTS.md). Add a focused regression test. For database changes, follow [the migration guide](docs/development/migrations.md).
3. Run `pnpm typecheck`, `pnpm test` and `pnpm build`. Check [the test guide](docs/development/testing.md) for runtime and platform checks.
4. Update affected documentation and the unreleased changelog. In the pull request describe the change, the commands you ran and any platforms you could not test. Include screenshots for UI changes.

Report sensitive issues through [the security policy](SECURITY.md).
