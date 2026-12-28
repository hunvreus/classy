# API concepts

Classy keeps one HTTP API surface under `/api/*`. We are not adding `/api/v1/*` or header versioning yet.

Every HTTP route is public-facing attack surface, even when it is undocumented. Protection comes from authentication, authorization, validation, rate limits, and careful response shaping.

The target agent contract lives in [`agent.md`](./agent.md). Internal app routes are code-owned and are not duplicated as an endpoint catalog.

## Route strategy

- Keep existing `/api/*` routes as the main API surface.
- Document only the subset we intentionally support for agents/scripts.
- Treat undocumented routes as app-owned and changeable.
- Add agent-specific routes only when the behavior is truly agent-specific, such as setup, discovery, state/snapshot, presence, events, or conflict-safe edit operations.
- Do not maintain a mirrored second API for the same capabilities.
- Do not hand-maintain Markdown endpoint lists for private app routes. Document reusable route patterns, auth rules, and response boundaries instead.

## Auth

The API supports different auth modes at the boundary:

- App UI: session cookie.
- Scripts use scoped API keys. Hosted MCP clients authorize with OAuth and PKCE. Both are managed under Settings → Connections.

Bearer token requests use:

```http
Authorization: Bearer clsy_...
```

Token requirements:

- Store hashed tokens, never raw tokens.
- Show only token prefixes after creation.
- Track name, scope/access level, expiry, creation time, last-used time, and revocation time.
- Enforce permissions through the same server services used by session requests.

## Response shape

Responses must be intentional. Do not blindly return raw DB rows when they include internal or sensitive fields.

Use the lightest shape that fits the route:

- Small/simple route: build the response object inline.
- Sensitive route: use an explicit allowlist mapper.
- Agent/script-supported route: keep the response stable and documented.
- Reused complex shape: use a named type and mapper.

DTOs are not a global requirement. The requirement is deliberate response shaping at route boundaries.

## Errors

Current app errors use:

```json
{
  "error": "Note not found",
  "code": "not_found"
}
```

Wrapped endpoints include `X-Request-Id` and may return `requestId` in error responses.

Structured errors can include stable `code` values, optional `details`, validation `issues`, and request IDs. Unexpected server errors are logged with method, path, request ID, status, and error code.

## Pagination

Do not add cursor pagination by default. Add it when an endpoint can return unbounded results or when clients need stable continuation.

When needed, use opaque cursors owned by the server:

```json
{
  "data": [],
  "nextCursor": null
}
```

## Documentation

Document the supported agent/script subset first. OpenAPI can cover that subset only when the surface is stable enough to be useful and validation or generation keeps the spec correct.

Do not treat OpenAPI as a product commitment for every internal app route.
