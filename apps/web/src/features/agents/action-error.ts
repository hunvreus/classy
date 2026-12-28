import { toast } from 'sonner'

import { getHttpErrorDisplay } from '@/lib/http'

export function reportAgentError(error: unknown) {
  if (error instanceof Error && error.name === 'AbortError') return
  const { title, description, requestId } = getHttpErrorDisplay(error)
  toast.error(title, { description: requestId ? description + ' Request ID: ' + requestId : description })
}
