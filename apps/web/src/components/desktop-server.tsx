import { toast } from 'sonner'

import { CloudServer } from '@/components/startup-icons'
import { Button } from '@/components/ui/button'
import { type DesktopHost, serverName } from '@/lib/desktop'

export function DesktopServer({ server, disabled, sidebar }: {
  server: DesktopHost
  disabled?: boolean
  sidebar?: boolean
}) {
  const host = server.origin && new URL(server.origin).host
  const name = serverName(server.origin, server.name)
  const label = name ? `${name} (${host})` : sidebar ? server.origin : host
  const loading = !host || server.loadingName
  return (
    <Button
      type="button"
      variant="ghost"
      className={sidebar
        ? 'ml-auto min-w-0 max-w-full shrink self-end gap-1.5 border-0 px-2 text-xs font-normal text-muted-foreground'
        : 'mb-4 max-w-full text-xs leading-4 font-normal text-muted-foreground'}
      aria-haspopup="dialog"
      aria-label={label ? `Manage servers, ${label}` : 'Manage servers'}
      aria-busy={loading}
      disabled={disabled}
      title={server.origin}
      onClick={() => void server.open().catch(() => toast.error(sidebar ? 'Couldn’t open Manage servers.' : 'Finish signing in before changing servers.'))}
    >
      {loading ? (
        <span className="truncate rounded bg-muted text-transparent" aria-hidden="true">{label || 'Manage servers'}</span>
      ) : (
        <>
          <CloudServer className="size-3.5" />
          {name && !sidebar ? (
            <span className="flex min-w-0" dir="ltr">
              <bdi className="truncate">{name}</bdi>
              <span className="flex max-w-[calc(100cqw-6rem)] shrink-0 whitespace-pre">
                {' ('}<span className="truncate">{host}</span>)
              </span>
            </span>
          ) : <span className="truncate" dir="ltr">{name || host}</span>}
        </>
      )}
    </Button>
  )
}
