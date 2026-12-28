import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { invoke } from './ipc'

const modes = { local: 'Local folder', onDemand: 'On demand', offline: 'Available offline' }
type Mode = keyof typeof modes
type Provider = 'finder' | 'files' | 'explorer' | null
type Workspace = { id: string; name: string }
export type Spaces = { user: string; provider: Provider; items: Workspace[] }
type Connection = {
  owner: string; workspace: string; selection?: string | null
  device: string; mode: Mode; label: string; paused: boolean; folder: string
  publish_new: boolean; publish_attachments: boolean
}
type Issue = { kind: 'missing' | 'attachment' | 'note'; receipt: string; local: string; remote?: string }
type Status = {
  config: { root: string; origin: string; folders: Connection[] }
  states: Record<string, string>
  retryable: string[]
  issues: Record<string, Issue | undefined>
}
type Update = (action: 'connect' | 'toggle' | 'disconnect' | 'open' | 'sync' | 'publish' | 'retry' | 'recover' | 'offline', input?: object) => void

function Availability({ offline, change }: { offline: boolean; change: (value: boolean) => void }) {
  const id = useId()
  return (
    <Field orientation="horizontal">
      <div className="min-w-0 flex-1">
        <FieldLabel htmlFor={id}>Keep available offline</FieldLabel>
        <FieldDescription>
          {offline ? 'Keep a downloaded copy of every file on this computer.' : 'On demand. Files download when you open them.'}
        </FieldDescription>
      </div>
      <Switch id={id} checked={offline} onCheckedChange={change} />
    </Field>
  )
}

function Setup({ workspace, spaces, root, update, cancel, busy }: {
  workspace: Workspace; spaces: Spaces; root: string; update: Update; cancel: () => void; busy: boolean
}) {
  const [offline, setOffline] = useState(false)
  const [custom, setCustom] = useState(false)
  const [publish, setPublish] = useState(false)
  const [name, setName] = useState(workspace.name.replace(/[/\\:]/g, '-'))
  return (
    <form className="grid gap-4" onSubmit={event => {
      event.preventDefault()
      update('connect', {
        owner: spaces.user, workspace: workspace.id, label: workspace.name,
        mode: spaces.provider ? offline ? 'offline' : 'onDemand' : 'local',
        publishNew: publish, custom, name: name.trim(),
      })
    }}>
      {spaces.provider ? (
        <Availability offline={offline} change={setOffline} />
      ) : (
        <>
          <Field>
            <FieldLabel htmlFor="directory">Local folder name</FieldLabel>
            <Input id="directory" value={name} disabled={custom} required onChange={event => setName(event.target.value)} />
            <FieldDescription className="wrap-anywhere">
              {custom ? 'Choose an empty folder when you start sync.' : 'A full copy will be stored in ' + root + '.'}
            </FieldDescription>
          </Field>
          <Field orientation="horizontal">
            <Checkbox id="custom" checked={custom} onCheckedChange={value => setCustom(value === true)} />
            <FieldLabel htmlFor="custom">Choose another empty folder</FieldLabel>
          </Field>
          <Field orientation="horizontal">
            <Checkbox id="publish" checked={publish} onCheckedChange={value => setPublish(value === true)} />
            <FieldLabel htmlFor="publish">Automatically publish new Markdown files</FieldLabel>
          </Field>
        </>
      )}
      <FieldDescription>
        Edits{spaces.provider || publish ? ', new Markdown files' : ''} and new supported attachments sync automatically,
        even after you sign out. People with access can see your changes.
      </FieldDescription>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={cancel}>Cancel</Button>
        <Button disabled={busy || (!custom && !spaces.provider && !name.trim())} type="submit">
          {busy ? 'Connecting…' : 'Start sync'}
        </Button>
      </DialogFooter>
    </form>
  )
}

function Confirm({ label, description, onConfirm }: { label: string; description: string; onConfirm: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild><Button variant="outline" size="sm">{label}</Button></AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{label}?</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{label}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function disconnectWarning(entry: Connection, provider?: Provider) {
  if (entry.mode !== 'local') {
    return 'Save your work and close any open files. Disconnecting can remove downloaded copies from this computer. Your workspace stays online.'
  }
  return 'Sync will stop. Files in ' + entry.folder + ' will stay on this computer.' +
    (provider ? ' Reconnecting will use a new location.' : '')
}

// Manage servers is available even if the current account or server is gone.
export function ServerConnections() {
  const client = useQueryClient()
  const key = ['desktop-connections']
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => invoke<Status>('settings', 'status'),
    gcTime: 0,
  })
  const remove = useMutation({
    mutationFn: ({ device, local }: { device: string; local: boolean }) =>
      invoke<Status>('settings', local ? 'disconnectLocal' : 'disconnect', { device, origin: data?.config.origin }),
    onSuccess: status => client.setQueryData(key, status),
  })
  if (!data?.config.folders.length) return null
  return (
    <section className="grid gap-2 text-sm" aria-label="File sync">
      <h3 className="font-medium">File sync</h3>
      <ul className="grid max-h-[25svh] gap-2 overflow-y-auto" inert={remove.isPending}>
        {data.config.folders.map(entry => {
          const failed = remove.isError && remove.variables.device === entry.device
          const local = failed && !remove.variables.local
          return (
            <li key={entry.device} className="grid gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate">{entry.label}</span>
                <Confirm label={local ? 'Disconnect locally' : 'Disconnect'}
                  description={disconnectWarning(entry) + (local
                    ? ' The server grant may remain active. Revoke it in Settings → Connections when you regain access.' : '')}
                  onConfirm={() => remove.mutate({ device: entry.device, local })} />
              </div>
              {failed && <p role="alert" className="text-xs wrap-anywhere text-destructive">
                {remove.error instanceof Error ? remove.error.message : String(remove.error)}
              </p>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function Connected({ entry, status, update, provider }: { entry: Connection; status: Status; update: Update; provider: Provider }) {
  const { device, mode, paused } = entry
  const local = mode === 'local'
  const issue = status.issues[device]
  const recover = (choice: string) => update('recover', { device, choice, receipt: issue?.receipt })
  return (
    <li className="grid gap-3 py-1 wrap-anywhere">
      <div>
        {entry.selection && <p className="font-medium">{entry.label}</p>}
        <p className="text-muted-foreground">{modes[mode]}{entry.folder && ' · ' + entry.folder}</p>
        {entry.publish_attachments && <p className="text-muted-foreground">{entry.publish_new
          ? 'New Markdown files and supported attachments publish automatically.'
          : 'New supported attachments upload automatically.'}</p>}
      </div>
      {!local && <Availability offline={mode === 'offline'} change={offline => update('offline', { device, offline })} />}
      <p role="status">{status.states[device]}</p>
      {local && provider && (
        <p className="text-muted-foreground">To use on-demand sync, disconnect and set up sync again. Your current folder will stay on disk.</p>
      )}
      {issue && (
        <>
          {issue.kind === 'missing' ? <p>Missing local file · {issue.local}</p> : (
            <div>
              <p>Compare both files before choosing which copy to keep.</p>
              <p>Local · {issue.local}</p>
              <p>Server · {issue.remote}</p>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {issue.kind === 'missing' ?
              <Confirm label="Restore local copy" description={issue.local} onConfirm={() => recover('restore')} /> :
              <Confirm label="Publish local copy" description={issue.local} onConfirm={() => recover('publish')} />}
            {issue.kind === 'attachment' &&
              <Confirm label="Use server copy" description={issue.local} onConfirm={() => recover('download')} />}
          </div>
        </>
      )}
      <div className="flex flex-wrap gap-2">
        {(local || !paused) && <Button size="sm" variant="outline" onClick={() => update('open', { device })}>
          {!local && provider === 'finder' ? 'Show in Finder' : !local && provider === 'explorer' ? 'Show in File Explorer' : 'Open folder'}
        </Button>}
        {local && !paused && !status.retryable.includes(device) && (
          <>
            <Button size="sm" variant="outline" onClick={() => update('sync', { device })}>Sync now</Button>
            {!entry.publish_new && <Button size="sm" variant="outline" onClick={() => update('publish', { device })}>Publish new note…</Button>}
          </>
        )}
        {status.retryable.includes(device) &&
          <Button size="sm" variant="outline" onClick={() => update('retry', { device })}>Retry</Button>}
        <Button size="sm" variant="outline" onClick={() => update('toggle', { device })}>{paused ? 'Resume' : 'Pause'}</Button>
        <Confirm label="Disconnect" onConfirm={() => update('disconnect', { device })}
          description={disconnectWarning(entry, provider)} />
      </div>
    </li>
  )
}

export function Drive({ workspace, close }: { workspace: string; close: () => void }) {
  const [status, setStatus] = useState<Status>()
  const [refreshError, setRefreshError] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const spaces = useQuery({ queryKey: ['sync-workspaces', workspace], queryFn: () => invoke<Spaces>('settings', 'spaces') })
  const space = spaces.data?.items.find(item => item.id === workspace)
  const entries = status?.config.folders.filter(item => item.owner === spaces.data?.user && item.workspace === workspace)
  const connected = !!entries?.length

  useEffect(() => {
    if (busy) return
    let active = true
    let timer: number
    async function refresh() {
      try {
        const result = await invoke<Status>('settings', 'status')
        if (active && !pending.current) {
          setStatus(result)
          setRefreshError(false)
        }
      } catch {
        if (active) setRefreshError(true)
      } finally {
        if (active) timer = window.setTimeout(refresh, 2000)
      }
    }
    void refresh()
    return () => { active = false; clearTimeout(timer) }
  }, [busy])

  async function run(action: Parameters<Update>[0], input?: object) {
    if (pending.current) return
    pending.current = true
    setError('')
    setBusy(true)
    try {
      setStatus(await invoke<Status>('settings', action, input))
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      if (message !== 'Cancelled') setError(message)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) close() }}>
      <DialogContent showCloseButton={!busy} className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{connected ? 'File sync' : 'Sync this workspace'}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {space ? space.name + ' on this computer' : 'Manage file sync for this workspace.'}
          </DialogDescription>
        </DialogHeader>
        {error && <p role="alert" className="text-sm wrap-anywhere text-destructive">{error}</p>}
        {refreshError && <p role="alert">Couldn’t check sync status. Retrying…</p>}
        {connected && status && spaces.data ? (
          <>
            <ul className="grid gap-4 text-sm" inert={busy}>
              {entries.map(entry => (
                <Connected key={entry.device} entry={entry} status={status} update={run} provider={spaces.data.provider} />
              ))}
            </ul>
            <DialogFooter><Button onClick={close} disabled={busy}>Done</Button></DialogFooter>
          </>
        ) : spaces.error || (spaces.data && !space) ? (
          <p role="alert">Couldn’t access this workspace. <Button variant="link" onClick={() => void spaces.refetch()}>Retry</Button></p>
        ) : !space || !status || !spaces.data ? (
          <p role="status">Loading sync settings…</p>
        ) : (
          <div inert={busy}>
            <Setup workspace={space} spaces={spaces.data} root={status.config.root} update={run} busy={busy} cancel={close} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
