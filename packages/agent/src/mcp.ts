import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { createClassyClient } from './client.ts'
import { createTools } from './tools.ts'

const server = createTools(workspaceId => createClassyClient({
  origin: process.env.CLASSY_AGENT_BASE_URL ?? 'http://127.0.0.1:3210',
  token: process.env.CLASSY_AGENT_TOKEN ?? '',
  workspaceId: workspaceId ?? process.env.CLASSY_AGENT_WORKSPACE_ID,
}))
await server.connect(new StdioServerTransport())
