import { CheckCheck, Download, FileText } from '@/components/icons'
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { defaultParseSearch, Link } from '@tanstack/react-router'
import { useEffect } from 'react'
import { toast } from 'sonner'

import { ReadFeedback } from '@/components/read-feedback'
import { Button } from '@/components/ui/button'
import { PopoverHeader, PopoverTitle } from '@/components/ui/popover'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { listNotifications, markNotificationsRead } from '@/lib/notifications/api'
import { queryKeys } from '@/lib/query'
import { cn } from '@/lib/utils'

const inbox = queryOptions({
  queryFn: listNotifications,
  queryKey: queryKeys.notifications(),
  refetchOnWindowFocus: true,
})

export function useSidebarNotifications() {
  const { data: unread = false } = useQuery({
    ...inbox,
    select: data => data.notifications.some(notification => !notification.readAt),
  })
  return {
    unread,
    render: (onNavigate: () => void) => <NotificationList unread={unread} onNavigate={onNavigate} />,
  }
}

function NotificationList({ unread, onNavigate }: { unread: boolean; onNavigate: () => void }) {
  // Read the latest result even if the request failed while the menu was closed.
  const query = useQuery({ ...inbox, retryOnMount: false })
  const queryClient = useQueryClient()
  const notifications = query.data?.notifications ?? []
  const { mutate: markRead, isPending, isError } = useMutation({
    mutationFn: markNotificationsRead,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.notifications() }),
    onError: () => toast.error('Couldn’t mark notifications as read.'),
  })

  useEffect(() => {
    if (!unread || isPending || isError || query.error || query.isFetching) return
    const ids = notifications.filter(item => !item.readAt).map(item => item.id)
    if (!ids.length) return
    let timeout: number | undefined
    function reset() {
      window.clearTimeout(timeout)
      if (!document.hidden) timeout = window.setTimeout(() => markRead(ids), 3000)
    }
    reset()
    document.addEventListener('visibilitychange', reset)
    return () => {
      document.removeEventListener('visibilitychange', reset)
      window.clearTimeout(timeout)
    }
  }, [isError, isPending, markRead, notifications, query.error, query.isFetching, unread])

  return (
    <>
      <PopoverHeader className="shrink-0 border-b px-3 py-2">
        <div className="flex items-center justify-between gap-3">
          <PopoverTitle>Notifications</PopoverTitle>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                disabled={!unread || isPending}
                onClick={() => markRead(undefined)}
                size="icon-xs"
                variant="ghost"
              >
                <CheckCheck />
                <span className="sr-only">Mark all as read</span>
              </Button>
            </TooltipTrigger>
            {unread && !isPending && <TooltipContent side="top">Mark all as read</TooltipContent>}
          </Tooltip>
        </div>
      </PopoverHeader>

      <ReadFeedback query={query} emptyTitle={!notifications.length ? 'No notifications' : undefined} />
      {notifications.length > 0 && (
        <div className="min-h-0 max-h-[520px] divide-y divide-border/50 overflow-y-auto scrollbar scrollbar-thin">
          {notifications.map(notification => {
            const isDownload = notification.resourceType === 'export'
            const readOne = () => {
              if (!notification.readAt) markRead([notification.id])
            }
            return (
              <div
                key={notification.id}
                className={cn('flex items-center gap-3 pr-3 hover:bg-muted/50', !notification.readAt && 'bg-muted/50')}
              >
                <button type="button" onClick={readOne} className="flex min-w-0 flex-1 items-center gap-3 py-2 pl-3 text-left">
                  <span className={cn('size-1.5 shrink-0 rounded-full', notification.readAt ? 'bg-muted-foreground/25' : 'bg-editor-caret')} />
                  <span className="min-w-0 space-y-1">
                    <span className="line-clamp-2 text-sm font-medium wrap-anywhere">{notification.title}</span>
                    <span className="block text-xs text-muted-foreground">{formatNotificationTime(notification.createdAt)}</span>
                  </span>
                </button>
                {notification.actionUrl && (
                  <Button asChild size="xs" variant="outline">
                    {isDownload ? (
                      <a download href={notification.actionUrl} onClick={readOne}>
                        <Download data-icon="inline-start" />Download
                      </a>
                    ) : (
                      <Link {...notificationLink(notification.actionUrl)} onClick={() => {
                        readOne()
                        onNavigate()
                      }}>
                        <FileText data-icon="inline-start" />See details
                      </Link>
                    )}
                  </Button>
                )}
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}

// Notification destinations can include a comment thread or a settings section.
function notificationLink(path: string) {
  const { pathname, search, hash } = new URL(path, window.location.origin)
  return { to: pathname, search: defaultParseSearch(search), hash: hash.slice(1) }
}

function formatNotificationTime(value: string) {
  const diffSeconds = Math.round((new Date(value).getTime() - Date.now()) / 1000)
  const absSeconds = Math.abs(diffSeconds)
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })

  if (absSeconds < 60) {
    return formatter.format(diffSeconds, 'second')
  }
  if (absSeconds < 3600) {
    return formatter.format(Math.round(diffSeconds / 60), 'minute')
  }
  if (absSeconds < 86_400) {
    return formatter.format(Math.round(diffSeconds / 3600), 'hour')
  }
  return formatter.format(Math.round(diffSeconds / 86_400), 'day')
}
