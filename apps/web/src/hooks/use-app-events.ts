import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { leaveSession } from '@/lib/auth/session'
import { accountId } from '@/lib/offline/storage'
import { applyUserEventInvalidation, dispatchBrowserUserEvent, parseUserEvent, userEventTypes } from '@/lib/user/events'
import { markPerf } from '@/lib/perf'
import { workspaceEventTypes } from '@/lib/workspace/events'

type Options = {
  enabled?: boolean
  onReconnect?: () => void
  onWorkspaceEvent?: (data: string) => void
  workspaceId?: string | null
}

/**
 * Opens the app event stream for the current shell.
 * Side effects: invalidates user-scoped queries and forwards workspace events to the caller.
 */
export function useAppEvents({ enabled = true, onReconnect, onWorkspaceEvent, workspaceId }: Options = {}) {
  const queryClient = useQueryClient()
  const onReconnectRef = useRef(onReconnect)
  const onWorkspaceEventRef = useRef(onWorkspaceEvent)

  useEffect(() => {
    onReconnectRef.current = onReconnect
  }, [onReconnect])

  useEffect(() => {
    onWorkspaceEventRef.current = onWorkspaceEvent
  }, [onWorkspaceEvent])

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      return
    }

    const url = workspaceId
      ? `/api/events?workspaceId=${encodeURIComponent(workspaceId)}`
      : '/api/events'
    const source = new EventSource(url)
    let shouldHandleOpenAsReconnect = false
    let lastErrorInvalidationAt = 0

    source.onopen = () => {
      if (!shouldHandleOpenAsReconnect) {
        shouldHandleOpenAsReconnect = true
        markPerf('workspace.events.open', { reconnect: false, workspaceId })
        return
      }

      markPerf('workspace.events.open', { reconnect: true, workspaceId })
      onReconnectRef.current?.()
    }
    source.onerror = () => {
      shouldHandleOpenAsReconnect = true
      markPerf('workspace.events.error', { workspaceId })
      const now = Date.now()
      if (now - lastErrorInvalidationAt >= 5_000) {
        lastErrorInvalidationAt = now
        onReconnectRef.current?.()
      }
    }
    source.onmessage = (message) => {
      onWorkspaceEventRef.current?.(message.data)
    }

    for (const eventType of workspaceEventTypes) {
      source.addEventListener(eventType, (message) => {
        markPerf('workspace.events.message', { eventType, workspaceId })
        onWorkspaceEventRef.current?.(message.data)
      })
    }

    for (const eventType of userEventTypes) {
      source.addEventListener(eventType, (message) => {
        if (eventType === 'session.revoked') {
          const event = parseUserEvent(message.data)
          const owner = accountId()
          if (event?.type !== 'session.revoked' || (owner && event.userId !== owner)) return
          source.close()
          queryClient.clear()
          void leaveSession('/login', owner)
          return
        }
        applyUserEventInvalidation(queryClient, message.data)
        dispatchBrowserUserEvent(message.data)
      })
    }

    return () => source.close()
  }, [enabled, queryClient, workspaceId])
}
