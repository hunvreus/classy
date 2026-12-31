import { connectionGuides, docsUrl } from '@classy/contracts/docs'
import { mcpResource } from './oauth'

export function agentManifest() {
  const resource = mcpResource()
  const origin = new URL(resource).origin
  return {
    name: 'Classy',
    description: 'Scoped document and workspace collaboration for AI agents.',
    docs: connectionGuides.api,
    connections: origin + '/settings/connections',
    apiBase: origin + '/api/agent',
    mcp: {
      url: resource,
      transport: 'streamable-http',
      auth: 'oauth',
      resourceMetadata: origin + '/.well-known/oauth-protected-resource/api/mcp',
      authorizationServerMetadata: origin + '/.well-known/oauth-authorization-server/api/auth',
      docs: connectionGuides.mcp,
    },
    auth: {
      type: 'bearer',
      tokenPrefix: 'clsy_agt_',
    },
    scopes: ['workspace', 'folder', 'note'],
    roles: ['view', 'comment', 'edit'],
    endpoints: {
      me: 'GET /api/agent/me',
      resources: 'GET /api/agent/resources',
      search: 'GET /api/agent/search',
      createFolder: 'POST /api/agent/folders',
      createNote: 'POST /api/agent/notes',
      readNote: 'GET /api/agent/notes/{noteId}',
      state: 'GET /api/agent/notes/{noteId}/state',
      snapshot: 'GET /api/agent/notes/{noteId}/snapshot',
      edits: 'POST /api/agent/notes/{noteId}/edits',
      ops: 'POST /api/agent/notes/{noteId}/ops',
      presence: 'POST /api/agent/notes/{noteId}/presence',
      pendingEvents: 'GET /api/agent/notes/{noteId}/events/pending',
      streamEvents: 'GET /api/agent/notes/{noteId}/events/stream',
      ackEvents: 'POST /api/agent/notes/{noteId}/events/ack',
    },
    files: {
      read: 'GET /api/workspaces/{workspaceId}/files/{fileId}/content',
      resolve: 'GET /api/workspaces/{workspaceId}/files/resolve',
      reserve: 'POST /api/workspaces/{workspaceId}/files/reserve',
      upload: 'POST /api/workspaces/{workspaceId}/files/{fileId}/content',
      update: 'PATCH /api/workspaces/{workspaceId}/files/{fileId}',
    },
    limitations: {
      events: 'Event history is limited. Refresh the note snapshot if the event cursor resets.',
    },
    rateLimits: {
      default: '120 requests per minute per token',
    },
  }
}

export function apiCatalog() {
  const { apiBase, docs, mcp } = agentManifest()
  return {
    linkset: [
      {
        anchor: apiBase,
        'service-desc': [{ href: new URL('/.well-known/agent.json', apiBase).href, type: 'application/json' }],
        'service-doc': [{ href: docs, type: 'text/html' }],
      },
      {
        anchor: mcp.url,
        'service-doc': [{ href: mcp.docs, type: 'text/html' }],
        'service-meta': [{ href: mcp.resourceMetadata, type: 'application/json' }],
      },
    ],
  }
}

export function agentInstructions(full: boolean) {
  const { apiBase, connections, mcp, endpoints, files } = agentManifest()
  const origin = new URL(apiBase).origin
  const lines = [
    '# Classy',
    '',
    '> Connect to this Markdown workspace with MCP or the REST API. Use the URLs below for this installation.',
    '',
    '- [API catalog](' + origin + '/.well-known/api-catalog)',
    '',
    '## Connect with MCP',
    '',
    'Add ' + mcp.url + ' as a Streamable HTTP server. Let the user sign in with OAuth and choose workspace access.',
    '- [Protected resource metadata](' + mcp.resourceMetadata + ')',
    '- [Authorization server metadata](' + mcp.authorizationServerMetadata + ')',
    '- [MCP setup](' + docsUrl + '/features/agents.md)',
    '',
    '## Connect with an API key',
    '',
    'Ask the user to create a scoped API key in [Connections](' + connections + ') and store it in a secret manager. Never paste keys into chat.',
    'Send Authorization: Bearer <key> to GET ' + apiBase + '/me. Choose an authorized workspace and send X-Workspace-Id with GET ' + apiBase + '/resources.',
    '- [Machine-readable API discovery](' + origin + '/.well-known/agent.json)',
    '- [API reference](' + docsUrl + '/api/agent.md)',
    '- [Full documentation](' + new URL('/llms-full.txt', docsUrl).href + ')',
    '',
  ]
  if (full) {
    lines.push('## API routes on ' + origin, '', 'Read a fresh snapshot before editing. On conflict, review the latest changes before retrying.', '',
      ...Object.values({ ...endpoints, ...files }).map(route => '- ' + route), '')
  }
  return lines.join('\n')
}
