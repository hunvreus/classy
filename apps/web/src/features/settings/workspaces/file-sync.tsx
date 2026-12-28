import { useQuery } from '@tanstack/react-query'
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { CloudOff, OctagonX, TriangleAlert } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { desktop } from '@/lib/desktop'
import { cn } from '@/lib/utils'
import { SettingsRow } from '../settings-row'

function subscribe(listener: () => void) {
  window.addEventListener('online', listener)
  window.addEventListener('offline', listener)
  return () => {
    window.removeEventListener('online', listener)
    window.removeEventListener('offline', listener)
  }
}

const alerts = {
  offline: { Icon: CloudOff, text: 'Offline', style: 'bg-muted text-muted-foreground' },
  stopped: { Icon: OctagonX, text: 'Sync stopped', style: 'bg-destructive/10 text-destructive' },
  attention: { Icon: TriangleAlert, text: 'Sync needs attention', style: 'bg-amber-500/10 text-amber-800 dark:text-amber-300' },
}

export function FileSync({ workspace, allowed = true, compact = false }: {
  workspace: string
  allowed?: boolean
  compact?: boolean
}) {
  if (!desktop()?.classySyncStatus) return null
  return <Status workspace={workspace} allowed={allowed} compact={compact} />
}

function Status({ workspace, allowed, compact }: { workspace: string; allowed: boolean; compact: boolean }) {
  const offline = useSyncExternalStore(subscribe, () => !navigator.onLine, () => false)
  const query = useQuery({
    queryKey: ['desktop-sync', workspace],
    queryFn: () => desktop()!.classySyncStatus!(workspace),
    refetchInterval: 20_000,
    retry: false,
    gcTime: 0,
  })
  const { refetch } = query
  useEffect(() => {
    const refresh = () => { void refetch() }
    window.addEventListener('classy-sync', refresh)
    return () => window.removeEventListener('classy-sync', refresh)
  }, [refetch])
  const status = offline ? 'offline' : query.data
  const alert = status && status in alerts ? alerts[status as keyof typeof alerts] : null
  const open = () => void desktop()?.classySync?.(workspace)
    .catch(() => toast.error('Couldn’t open file sync settings.'))
  if (compact) {
    if (!alert) return null
    if (status === 'offline') return (
      <div role="status" className={cn('flex items-center gap-2 rounded-md px-2 py-1.5 text-xs', alert.style)}>
        <alert.Icon className="size-4" />{alert.text}
      </div>
    )
    return (
      <Button type="button" variant="ghost" size="sm" className={cn('w-full justify-start text-xs', alert.style)}
        aria-haspopup="dialog" onClick={open}>
        <alert.Icon /> {alert.text}
      </Button>
    )
  }

  const description = !allowed ? 'File sync has been disabled by a workspace admin.'
    : alert?.text ?? (query.isError ? 'Couldn’t check sync status.' : status === 'paused' ? 'Sync paused'
      : status ? 'Changes sync automatically.' : 'Access this workspace from your file manager.')
  return (
    <section className="space-y-4">
      <h2 className="text-base font-semibold">File sync</h2>
      <div className="rounded-lg border bg-card">
        <SettingsRow controlClassName="md:flex md:justify-end" label={
          <>
            <span className="text-sm font-medium">Sync on this computer</span>
            <p className="text-sm text-muted-foreground">{description}</p>
          </>
        }>
          <Button variant="outline" disabled={offline || (!query.data && !allowed)} aria-haspopup="dialog" onClick={open}>
            {query.data || query.isError ? 'Manage sync' : 'Sync this workspace…'}
          </Button>
        </SettingsRow>
      </div>
    </section>
  )
}
