# Classy

## Scope and review

- Default to the smallest complete change that solves the request. Fix the cause. Refactor the affected code when it removes duplication, clarifies ownership or makes the change safer. Avoid splitting files solely to reduce line counts.
- Batch related fixes and verify them together. Record unrelated, actionable findings in [TODO.md](TODO.md) and keep the current task focused.
- Reserve app-wide reviews for explicit requests, substantial cross-cutting changes or release preparation. When seeking second opinions, group related questions into one pass per reviewer. Recheck only unresolved findings or changes that could invalidate a conclusion.
- Stop when the requested behavior is verified and relevant blockers are resolved. Avoid reopening settled decisions or starting another review cycle for speculative improvements.

## Working here

- Keep answers concise, technical and direct. State what a partial change leaves out.
- Read [ARCHITECTURE.md](ARCHITECTURE.md) before changing subsystem boundaries. Record consequential decisions, data flow and invariants there.
- Keep Hono handlers in `packages/server/src/http` thin. Put validation, permissions and database behavior in server services under `packages/server/src`. Use Drizzle schemas and migrations for data models.
- Keep TanStack route files in `apps/web/src/routes` limited to routing, loaders, search validation, guards, pending and error handling, and rendering a feature component. Keep UI trees, state machines, SVG and business logic out of routes.
- Put product UI and logic in `apps/web/src/features/<domain>`, client helpers in `apps/web/src/lib` and reusable cross-feature components in `apps/web/src/components`. Never put feature folders there. Reserve `components/ui` for shadcn registry primitives.
- Follow the [interface conventions](docs/development/interface.md) for UI, errors, empty states and mobile checks. Share layouts only across routes or at a TanStack layout boundary. Prefer domain names like `WorkspaceLayout` over vague names like shell, frame, surface, panel or container.
- Prefer small functions, clear short names and simple control flow with maps, arrays and plain objects. Normalize inputs at boundaries. Make types, outputs, side effects and failures explicit. Comment only non-obvious intent, constraints and tradeoffs.
- Use strict types, narrow interfaces and top-level type imports. Verify dependency typings. Never change behavior to silence type errors. Scope and explain unavoidable `any`.
- Keep bindings and configuration controls data-driven. Remove superseded code and simplify touched dependencies. Ask before removing intentional behavior. Preserve backward compatibility only when requested.

## Verification

- Add focused tests for changes to behavior, permissions, parsing, persistence, jobs, exports, notifications and API contracts. Reproduce bugs in regression tests. Run the narrowest relevant checks first, then broader checks for shared behavior. See [testing](docs/development/testing.md).
- For documentation-only changes, check the affected text, links and formatting. Follow the public documentation checks below when applicable. For UI-only changes, use focused checks. For shared behavior, also typecheck.
- For significant cross-cutting changes run `pnpm typecheck`, `pnpm test` and `pnpm build` once at the end. Run integration suites and desktop builds only when relevant. Avoid overlapping expensive checks. Rerun only checks that failed or whose results later changes could affect.
- Fix failures or explain stale expectations when updating them. Never delete tests to make a suite pass. Report failed and skipped checks.

## Documentation

- Update affected docs and examples alongside behavior, configuration, workflow, API and architecture changes. Start with the reader and the task. A screen, route or implementation change alone does not warrant a page.
- Follow Diátaxis. Give each page one purpose. A tutorial leads to a visible result. A how-to solves a specific task. Reference gives exact names, defaults and limits. Explanation describes why something works. Link between them.
- Write public help in `../classy-website/docs/` and register pages in its `docs.json`. Address readers directly, use sentence case and exact UI labels, put warnings before risky steps and show how to verify the result. Keep technical details only where the reader needs them, such as API and CLI reference.
- Verify examples against the intended version. Run `pnpm build` then `pnpm test` in `../classy-website` for public changes. Check navigation, search, Markdown exports and links from `packages/contracts/docs.ts`. Never edit generated output.
- Keep [engineering docs](docs/index.md) here. Use `docs/features/` for product invariants, `docs/api/` for supported integration contracts and `docs/development/` for contributor and operator procedures. Keep internals, proposals and testing instructions out of public guides.
- Prefer existing pages. No empty categories, placeholders, private route catalogs, unvalidated OpenAPI specs or nested README files under `docs/`. Keep temporary notes, audits and baselines in `.tmp/`, issues or temporary branches.
- Keep the [README](README.md) focused on overview, setup and commands. Record implemented visible changes in [CHANGELOG.md](CHANGELOG.md) using Keep a Changelog. Maintain [TODO.md](TODO.md) as the only outstanding work list.

## Releases

- Follow the [deployment guide](docs/development/deployment.md) or [desktop release instructions](docs/development/desktop.md). Confirm the exact target and revision before publishing or deploying.
