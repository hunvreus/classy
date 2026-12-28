import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { ClassyError, type createClassyClient } from './client.ts'

type Client = ReturnType<typeof createClassyClient>
type Tools = { [K in keyof Client]: (...args: Parameters<Client[K]>) => Promise<unknown> }

export function createTools(clientFor: (workspaceId?: string) => Tools) {
const client = clientFor()
const server = new McpServer({ name: 'classy', version: '0.1.0' })

async function result(operation: () => Promise<unknown>) {
  try {
    return { content: [{ type: 'text' as const, text: JSON.stringify(await operation()) }] }
  } catch (error) {
    const text =
      error instanceof ClassyError
        ? error.message
        : 'Invalid input, connection failure or unexpected Classy response. Verify state before retrying writes.'
    return { isError: true, content: [{ type: 'text' as const, text }] }
  }
}

const read = { readOnlyHint: true }
const note = z.string().regex(/^[a-zA-Z0-9_-]+$/)
const baseToken = z.string().min(1).describe('mutationBase.token from the reviewed note snapshot')
server.registerTool(
  'classy_me',
  {
    description: 'Check the connected Classy agent and capabilities.',
    inputSchema: z.object({}),
    annotations: read,
  },
  () => result(client.me),
)
server.registerTool(
  'classy_list',
  {
    description: 'List accessible notes, folders and files.',
    inputSchema: z.object({ workspaceId: z.string().min(1).optional(), cursor: z.string().optional() }),
    annotations: read,
  },
  ({ cursor, workspaceId }) => result(() => clientFor(workspaceId).list(cursor)),
)
server.registerTool(
  'classy_search',
  {
    description: 'Search accessible names and note snippets.',
    inputSchema: z.object({ workspaceId: z.string().min(1).optional(), query: z.string().min(1) }),
    annotations: read,
  },
  ({ query, workspaceId }) => result(() => clientFor(workspaceId).search(query)),
)
server.registerTool(
  'classy_read',
  {
    description: 'Read current Markdown and revision token.',
    inputSchema: z.object({ note }),
    annotations: read,
  },
  ({ note }) => result(() => client.read(note)),
)
server.registerTool(
  'classy_create',
  {
    description: 'Create a Markdown note. Verify the destination before publishing.',
    inputSchema: z.object({ workspaceId: z.string().min(1).optional(), content: z.string(), parentFolderId: z.string().min(1).optional() }),
  },
  ({ content, parentFolderId, workspaceId }) => result(() => clientFor(workspaceId).create(content, parentFolderId)),
)
server.registerTool(
  'classy_replace',
  {
    description: 'Replace the first exact match in a reviewed note. A stale token fails.',
    inputSchema: z.object({ note, baseToken, oldText: z.string().min(1), newText: z.string() }),
  },
  ({ note, baseToken, oldText, newText }) => result(() => client.replace(note, baseToken, oldText, newText)),
)
server.registerTool(
  'classy_comment',
  {
    description: 'Add a comment anchored to a quote. Do not retry blindly.',
    inputSchema: z.object({ note, baseToken, quote: z.string().min(1), text: z.string().min(1) }),
  },
  ({ note, baseToken, quote, text }) => result(() => client.comment(note, baseToken, quote, text)),
)

return server
}
