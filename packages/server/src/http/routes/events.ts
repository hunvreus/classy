import { defineEndpoint } from '@/server/http/endpoint'

import { requireSession, withApiHandler } from '@/server/api'
import { isAccessInvalidationForUser, subscribeAccessInvalidations } from '@/server/events/access'
import { subscribeUserEvents } from '@/server/user/events'
import { subscribeWorkspaceEvents } from '@/server/workspace/events'
import { getWorkspaceMetadata } from '@/server/workspace/view'

export const endpoint = defineEndpoint('/api/events', {
  GET: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    const workspaceId = new URL(request.url).searchParams.get('workspaceId')?.trim() || null
    const membership = workspaceId
      ? await authorizeWorkspaceEvents(session.user.id, workspaceId)
      : null

    const encoder = new TextEncoder()
    let cancelled = false
    let cancel: (() => void) | undefined
    const stream = new ReadableStream({
      cancel() { cancelled = true; cancel?.() },
      start(controller) {
        let closed = false
        const send = (chunk: string) => {
          if (closed) {
            return false
          }

          try {
            controller.enqueue(encoder.encode(chunk))
            return true
          } catch (error) {
            fail('send', error)
            return false
          }
        }
        const sendEvent = (phase: string, type: string, payload: unknown) => {
          let data: string
          try {
            data = JSON.stringify(payload)
          } catch (error) {
            fail(phase, error)
            return
          }

          if (!send(`event: ${type}\n`)) {
            return
          }
          send(`data: ${data}\n\n`)
        }
        const unsubscribers: Array<() => void> = []
        let heartbeat: ReturnType<typeof setInterval> | null = null

        if (workspaceId) {
          if (membership) unsubscribers.push(subscribeWorkspaceEvents(workspaceId, (event) => {
            try {
              sendEvent('workspace_event', event.type, event)
            } catch (error) {
              fail('workspace_event', error)
            }
          }))

          unsubscribers.push(subscribeAccessInvalidations(workspaceId, (event) => {
            try {
              if (isAccessInvalidationForUser(event, session.user.id)) {
                cleanup()
              }
            } catch (error) {
              fail('access_event', error)
            }
          }))
        }

        unsubscribers.push(subscribeUserEvents(session.user.id, (event) => {
          try {
            if ('workspaceId' in event && event.workspaceId && workspaceId && event.workspaceId !== workspaceId) {
              return
            }

            sendEvent('user_event', event.type, event)
            if (event.type === 'session.revoked') cleanup()
          } catch (error) {
            fail('user_event', error)
          }
        }))

        heartbeat = setInterval(() => send(': ping\n\n'), 25_000)
        function fail(phase: string, error: unknown) {
          logStreamFailure(phase, error, {
            userId: session.user.id,
            workspaceId,
          })
          cleanup()
        }

        function cleanup() {
          if (closed) {
            return
          }
          closed = true
          if (heartbeat) {
            clearInterval(heartbeat)
          }
          request.signal.removeEventListener('abort', cleanup)
          for (const unsubscribe of unsubscribers) {
            try {
              unsubscribe()
            } catch (error) {
              logStreamFailure('unsubscribe', error, {
                userId: session.user.id,
                workspaceId,
              })
            }
          }

          try {
            if (!cancelled) controller.close()
          } catch (error) {
            logStreamFailure('close', error, {
              userId: session.user.id,
              workspaceId,
            })
          }
        }

        cancel = cleanup
        if (request.signal.aborted) return cleanup()
        request.signal.addEventListener('abort', cleanup, { once: true })
        send(': connected\n\n')
      },
    })

    return new Response(stream, {
      headers: {
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'Content-Type': 'text/event-stream',
      },
    })
  }),
})

async function authorizeWorkspaceEvents(userId: string, workspaceId: string) {
  const metadata = await getWorkspaceMetadata(userId, workspaceId)
  return metadata.permissions.membershipRole
}

function logStreamFailure(
  phase: string,
  error: unknown,
  context: { userId: string; workspaceId: string | null },
) {
  console.error('[app-events] stream failed', {
    error,
    phase,
    userId: context.userId,
    workspaceId: context.workspaceId,
  })
}
