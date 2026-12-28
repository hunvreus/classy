# Connections

Use **Settings → Connections** to manage your API keys, connected applications and synced devices. Each section has a **Setup guide**. Search by application name, key name or key prefix.

## Connect an MCP app

1. Under **Connected applications**, click **Connect app** and choose your client.
2. Click **Copy URL**. Add that address as a Streamable HTTP server in your client. Use the address from your own Classy server, including the `/api/mcp` path.
3. Sign in through the client, check the app name and redirect address, then choose the workspaces, permissions and duration. The app appears in Connections after you approve it.
4. To revoke access, return to **Connected applications** and click **Disconnect**.

For a local client that uses standard input and output, follow [Local MCP and skill](../api/agent.md#local-mcp-and-skill).

## Apps and API keys

- OAuth consent lasts 7, 30, 90 or 365 days or until revoked (default). A client can still require sign-in again when its refresh token expires. API keys always expire.
- Create a separate expiring API key for each script. Save the secret when it appears. Revoke lost keys and replace them in the tool.
- Read access is required. Enable **Create and edit notes and files** for write access. Select workspaces by name or turn off **Restrict workspaces** for all current and future workspaces. Each selected workspace has a copy button for its ID. Classy evaluates membership and direct shares on every request. Public links alone grant no integration access.
- Workspace administrators can disable external integrations, limit them to reading or allow editing. The most restrictive applicable permission wins. Losing access to a workspace removes access through your personal connections.
- Connections cannot manage sharing, create credentials, administer accounts or workspaces, or permanently delete resources. Content changes retain connection attribution.

Under **Workspace settings → API & MCP**, copy the REST API base URL (`/api/agent`) or MCP server URL (`/api/mcp`), open the guides or follow **Manage connections** to manage personal API keys and connected apps. The **File sync** section controls device access separately.

**External access** limits what personal API keys and MCP apps can do in this workspace. To restrict a personal key to one workspace, select it when creating the key in **Settings → Connections**.

**Connections used here** groups personal connections by MCP client and combines personal API keys in one row. Only connections used in this workspace or blocked here appear. Select **Manage** to see each owner, connection reference, maximum access and last use. Personal key names and token prefixes stay private. Blocking affects only the selected connection in this workspace. A later connection needs its own block.

Last use records a request context, even if the operation subsequently fails. Access can be limited to a shared note or folder. History identifies the owner and client, such as “Alice via Claude” or “Alice via API key”. MCP client names are self-reported.

## Synced devices

[Pair a device](https://classy.md/docs/guides/connect-drive/#pair-a-device) to sync your files. **On demand** lists files and downloads content when opened. **Available offline** proactively fetches the entire selection. Both modes let you edit existing files. Pause Drive before switching modes. A private local folder remains an explicit fallback for computers without a filesystem provider.

Administrators can turn off **Allow file sync** in workspace settings independently of app access. Revocation prevents subsequent server access. Downloaded files and unsent edits can remain on disk.

See the [MCP, SDK and filesystem guide](../api/agent.md#local-agent-tools).
