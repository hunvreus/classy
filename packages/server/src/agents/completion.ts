import { agentInstanceId, updateAgentPresence } from './api'
import type { AgentEditSelection } from './edits'
import type { AgentContext } from './service'

export async function recordCompletion(
  context: AgentContext,
  request: Request,
  noteId: string,
  selection: AgentEditSelection | null | undefined,
  summary: string,
) {
  try {
    await updateAgentPresence(context, noteId, {
      instanceId: agentInstanceId(request), selection: selection ?? null, status: 'completed', summary,
    })
  } catch (error) {
    console.error('[agent-api] presence update failed', { agentId: context.agent.id, error, noteId })
  }
}
