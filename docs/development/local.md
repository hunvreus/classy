# Local development

Use the versions in `mise.toml` for Node, pnpm and Rust. The workspace enforces a one-day minimum release age. Use `pnpm install --frozen-lockfile` to reproduce the verified dependency graph.

Use the root [README](../../README.md) for setup commands and environment variables. This document records the development workflow expectations.

## Local SQLite app

Run `pnpm local` from the repository root and open [127.0.0.1:3210](http://127.0.0.1:3210). Use the same URL in Classy for Mac. Vite updates the web client on save and proxies HTTP and WebSocket requests to the local API. Collaboration uses 3211 and the API uses 3212 internally. Saving server code, shared contracts or SQL migrations rebuilds the API. Node checks shared contract imports before the running API stops. If a check fails, correct the import and save again. The previous API stays available during a failed rebuild. On a first start, requests return 503 until the check passes. Use `pnpm local 4210` for ports 4210–4212. Stop with Ctrl+C.

Each dev port has its own Vite cache under `node_modules/.vite-classy-<port>`. If the cache disappears, the web server restarts automatically. To verify recovery, load the sign-in screen, move the port’s `deps` directory aside, wait for Vite to restart, then reload the page. Check that the form renders and the API process stays running. A successful readiness check alone won’t catch missing browser modules.

For offline testing, stop the dev server and run `pnpm local:preview`. This builds a production frontend with a service worker. Both commands use the same local data directory.

Configure at least one sign-in method before starting the server. Shell variables override `.env.local`, which overrides `.env`. Restart after changes.

The web form hides unconfigured methods. Desktop keeps their controls in place and disables them. The client shows Classy’s terms and privacy links on desktop and at `https://app.classy.md`. Other web origins omit them.

The launcher reads only email and OAuth settings, uses its own session secret and keeps SQLite, attachments and room data under `.data/local`. To back it up, stop the process and copy the entire directory, including `secret`.

After `pnpm build:local`, run `pnpm test:local` with the pinned Rust toolchain, cached crates and Playwright Firefox installed. It uses temporary directories, ports 18810–18811 and 18816–18817, and simulated mail delivery. On macOS, run `pnpm build:desktop` and `bash scripts/test/desktop.sh --node-only` for the native lifecycle checks.

## Email sign-in

For Resend, set `EMAIL_PROVIDER=resend`, `EMAIL_FROM` and `RESEND_API_KEY` in `.env.local`. Use an authorized sender and a development key. For SMTP, use the settings in [the example environment](../../.env.example).

Both local launch modes send real messages, including sign-in codes and invitations. Sign in with an address you control. Email sign-in requires complete provider settings.

## Updating shadcn/ui

Classy uses the `radix-nova` registry configured in `components.json`. The CLI version and the generated files in `apps/web/src/components/ui` are independent. Preview changes with `pnpm dlx shadcn@latest add button --diff`. For a full refresh, generate the installed components in a disposable project with the same configuration and compare the source, dependencies, mobile hook and styles before applying changes.

### Local customizations

Keep control defaults in the primitive and feature-specific states at the call site. Formatting uses controlled Toggle buttons. Link and ALT open panels and expose their expanded state. Shared control typography, overlay shadows and animations are Tailwind theme tokens. Apply them explicitly to the relevant controls. Avoid global slot selectors for product styling.

| Component | What to preserve |
| --- | --- |
| Avatar | Seeded gradient fallbacks, square workspace and round user shapes, tone variants, additional sizes, icon fallbacks, matching group and badge sizes, and no-referrer image requests. |
| Command | Keep the hidden title and description inside the portaled dialog content. Workspace search uses them for its accessible name and description. |
| Dropdown menu | Keep subtle foreground colors, explicit pointer hover and keyboard focus colors, and matching shortcut and submenu states. |
| Native select | The editor bubble menu styles the select and chevron independently through `selectClassName` and `iconClassName`. |
| Popover | Keep the optional `portal={false}` used by the folder destination picker inside dialogs. |
| Select | Preserve the trigger foreground, chevron hover and focus treatment, and list colors shared with dropdown menus. |
| Sidebar | Preserve per-sidebar local storage, optional persistence, controlled mobile state, nested item spacing, active weight and subtle labels. The workspace owns the sidebar shortcut. Registering the registry's global Mod+B would conflict with bold. |
| Sonner | Use the resolved theme from Classy's theme provider. Keep the toast radius in the component. |
| Table | Keep the thin horizontal scrollbar on the overflow wrapper. |

Use the existing `cn` helper from `@/lib/utils`. The registry may suggest packages named `cn` and `next-themes`, but Classy already provides both integrations. Empty uses an imported React component props type. The OTP root owns its gap.

Keep product-specific sizing at the call site. Nova's `sm` and `icon-sm` buttons are both 28 px tall. Their default icons are 14 px and 16 px respectively. The note header explicitly uses 16 px icons for the mode and sharing buttons to match adjacent icon buttons.

## Google and GitHub sign-in

The launcher reads `GOOGLE_CLIENT_ID` with `GOOGLE_CLIENT_SECRET` and `GITHUB_CLIENT_ID` with `GITHUB_CLIENT_SECRET`. Set both values for each provider you want to enable. Set either value to an empty string to disable that provider. Restart the server after changes.

Register these exact callbacks for the default loopback origin.

- Google uses `http://127.0.0.1:3210/api/auth/callback/google`.
- GitHub uses `http://127.0.0.1:3210/api/auth/callback/github`.

Use the actual scheme, hostname and port if you change origins. Use dedicated development OAuth apps and test accounts.

With the server running, use `pnpm test:oauth` to check the web and desktop callback URLs and request the live Google and GitHub sign-in pages without following redirects or signing in. Pass a custom port as `pnpm test:oauth 4210`. This opt-in check requires both providers. A login prompt does not prove the final account consent or token exchange. The offline suite simulates Google and GitHub responses, including successful and denied desktop sign-ins.

## Diagnostics

Check `/api/health` for HTTP liveness and `/api/ready` for the database and collaboration service. For production setup see [single-node SQLite](sqlite.md).

## Performance timing

Classy has temporary client-side navigation timing in `apps/web/src/lib/perf.ts`. It is for diagnosis only, is off by default, and does not send telemetry.

Enable it locally in the browser console:

```js
localStorage.setItem('classy-perf', '1')
location.reload()
```

Enable it for one production browser session by adding `?classy_perf=1` to the current URL. Disable that session with `?classy_perf=0`.

Disable it:

```js
localStorage.removeItem('classy-perf')
location.reload()
```

When enabled, note switching logs `[perf]` entries to the browser console, creates `classy:*` Performance marks/measures, and keeps a capped JSON copy on `document.documentElement.dataset.classyPerfLog` for quick inspection. It currently measures coarse phases only: note selection, route commit, note data readiness, collab session readiness, editor mount mode, note query/prefetch timing, collab query/prefetch timing, root/default-route timing, settings back-to-app timing and preload, workspace route resolution, workspace shell query timing, EventSource reconnects, workspace event types, and React Query invalidation branches. Do not add high-frequency marks such as typing, cursor movement, or per-render instrumentation.
