import type { QueryClient } from '@tanstack/react-query'

import { queryKeys } from '@/lib/query'

export const userEventTypes = [
  'exports.invalidate',
  'imports.invalidate',
  'notifications.invalidate',
  'session.revoked',
] as const

const browserUserEventName = 'classy:user-event'

export type UserEvent =
  | {
      type: 'exports.invalidate'
      userId: string
      workspaceId?: string
    }
  | {
      type: 'imports.invalidate'
      userId: string
      workspaceId: string
    }
  | {
      type: 'notifications.invalidate' | 'session.revoked'
      userId: string
    }

/**
 * Parses event-stream JSON into the user event contract.
 * Output is intentionally shallow-validated because event payloads are produced by same-origin routes.
 */
export function parseUserEvent(data: string): UserEvent | null {
  try {
    const parsed = JSON.parse(data) as UserEvent
    if (!userEventTypes.includes(parsed?.type) || typeof parsed.userId !== 'string') return null
    if (parsed.type === 'imports.invalidate' && typeof parsed.workspaceId !== 'string') return null
    return parsed
  } catch {
    return null
  }
}

export function applyUserEventInvalidation(queryClient: QueryClient, data: string) {
  const event = parseUserEvent(data)
  if (!event) {
    return
  }

  if (event.type === 'notifications.invalidate') {
    void queryClient.invalidateQueries({ queryKey: queryKeys.notifications() })
    return
  }

  if (event.type === 'exports.invalidate') {
    void queryClient.invalidateQueries({ queryKey: queryKeys.userExports() })
    return
  }

  if (event.type === 'imports.invalidate') {
    void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceImports(event.workspaceId) })
  }
}

export function dispatchBrowserUserEvent(data: string) {
  if (typeof window === 'undefined') {
    return
  }

  window.dispatchEvent(new CustomEvent(browserUserEventName, { detail: data }))
}

export function subscribeBrowserUserEvents(listener: (event: UserEvent) => void) {
  if (typeof window === 'undefined') {
    return () => {}
  }

  const handle = (event: Event) => {
    if (!(event instanceof CustomEvent) || typeof event.detail !== 'string') {
      return
    }

    const parsed = parseUserEvent(event.detail)
    if (parsed) {
      listener(parsed)
    }
  }

  window.addEventListener(browserUserEventName, handle)
  return () => window.removeEventListener(browserUserEventName, handle)
}
