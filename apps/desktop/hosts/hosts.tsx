import { serverName } from '@/lib/desktop'
import { type ReactNode, useEffect, useState } from 'react'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Pencil, Plus, Trash2 } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { FieldError } from '@/components/ui/field'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'

type Snapshot = { list: string[]; selected: string; cloud: string; names: Record<string, string> }
type Edit = { action: 'save' | 'rename'; url: string; name: string }
type Request = Edit | { action: 'list' | 'close' } | { action: 'remove' | 'use' | 'openFooterLink'; url: string }
type Bridge = Window & {
  webkit?: { messageHandlers?: { hosts?: { postMessage(input: Request & { ticket?: string }): Promise<Snapshot | null> } } }
  __TAURI__?: { core: { invoke(command: string, args: { input: Request }): Promise<Snapshot | null> } }
}

function send(input: Request, ticket?: string) {
  if (ticket) {
    const bridge = (window as Bridge).webkit?.messageHandlers?.hosts
    if (!bridge) throw new Error('Missing sign-in bridge')
    return bridge.postMessage({ ...input, ticket })
  }
  const app = window as Bridge
  return app.webkit?.messageHandlers?.hosts?.postMessage(input) ?? app.__TAURI__!.core.invoke('hosts', { input })
}

export async function openFooterLink(url: string, ticket?: string) {
  if (!ticket) throw new Error('Missing login ticket')
  await send({ action: 'openFooterLink', url }, ticket)
}

export async function readServerName(origin: string, ticket?: string) {
  const result = await send({ action: 'list' }, ticket)
  return result?.names[origin] ?? null
}

function addressFor(origin: string, list: string[]) {
  const { host } = new URL(origin)
  return list.some(value => value !== origin && new URL(value).host === host) ? origin : host
}

function ServerForm({ draft, busy, error, change, save, cancel }: {
  draft: Edit
  busy: boolean
  error: string
  change: (draft: Edit) => void
  save: (input: Edit) => void
  cancel: () => void
}) {
  const adding = draft.action === 'save'
  const url = draft.url.trim()
  const name = draft.name.trim()
  const nameError = name.toLowerCase() === 'classy cloud'
    ? 'Classy Cloud is reserved for app.classy.md.'
    : /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(name) ? 'Use a single line of up to 64 characters.' : ''
  const disabled = busy || !url || !!nameError

  return (
    <form className="grid min-w-0 gap-4" onSubmit={event => {
      event.preventDefault()
      if (!disabled) save({ ...draft, url, name })
    }}>
      <label className="grid min-w-0 gap-1.5">
        <span className="font-medium">Server address</span>
        <Input required autoFocus={adding} readOnly={!adding} placeholder="https://notes.example.org"
          autoCapitalize="none" autoComplete="off" spellCheck={false}
          value={draft.url} disabled={busy} aria-invalid={adding && !!error} aria-describedby={adding && error ? 'host-error' : undefined}
          onChange={event => change({ ...draft, url: event.target.value })} />
      </label>
      {adding && error && <FieldError id="host-error">{error}</FieldError>}
      <label className="grid min-w-0 gap-1.5">
        <span className="font-medium">Name <span className="font-normal text-muted-foreground">(optional)</span></span>
        <Input autoFocus={!adding} maxLength={64} placeholder="Studio" autoComplete="off" value={draft.name}
          disabled={busy} aria-invalid={!!nameError} aria-describedby={nameError ? 'host-error' : undefined}
          onChange={event => change({ ...draft, name: event.target.value })} />
      </label>
      {(nameError || (!adding && error)) && <FieldError id="host-error">{nameError || error}</FieldError>}
      <DialogFooter className="flex-row justify-end">
        <Button type="button" variant="outline" disabled={busy} onClick={cancel}>Cancel</Button>
        <Button type="submit" disabled={disabled}>{busy && adding ? 'Checking…' : 'Save'}</Button>
      </DialogFooter>
    </form>
  )
}

function ServerRow({ url, data, busy, rename, remove }: {
  url: string
  data: Snapshot
  busy: boolean
  rename: (draft: Edit) => void
  remove: () => void
}) {
  const title = serverName(url, data.names[url])
  const host = addressFor(url, data.list)
  const label = title ? title + ' ' + host : host
  return (
    <div className="flex min-h-9 min-w-0 items-center gap-1">
      <label title={url} className="flex min-w-0 flex-1 items-center gap-2 py-2">
        <RadioGroupItem value={url} aria-label={label} />
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
          {title && <bdi className="max-w-full truncate font-medium">{title}</bdi>}
          <span dir="ltr" className={title ? 'text-muted-foreground wrap-anywhere' : 'font-medium wrap-anywhere'}>{host}</span>
        </span>
      </label>
      {url !== data.cloud && (
        <>
          <Button type="button" size="icon-sm" variant="ghost" aria-label={'Rename ' + label} disabled={busy}
            onClick={() => rename({ action: 'rename', url, name: data.names[url] ?? '' })}>
            <Pencil />
          </Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="destructive" size="icon-sm" aria-label={'Remove ' + label} disabled={busy}>
                <Trash2 />
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent size="sm">
              <AlertDialogHeader>
                <AlertDialogTitle>Remove server?</AlertDialogTitle>
                <AlertDialogDescription className="wrap-anywhere">
                  {host} will be removed from your saved servers.
                  {data.selected === url && ' This will switch you to Classy Cloud (app.classy.md).'}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={remove}>Remove</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      )}
    </div>
  )
}

export function Hosts({ ticket, onClose, children }: { ticket?: string; onClose?: () => void; children?: ReactNode }) {
  const [data, setData] = useState<Snapshot>()
  const [choice, setChoice] = useState('')
  const [editing, setEditing] = useState<Edit>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function edit(draft?: Edit) {
    setEditing(draft)
    setError('')
  }

  async function run(input: Request) {
    setBusy(true)
    setError('')
    try {
      const result = await send(input, ticket)
      if (input.action === 'rename' && input.url === result?.selected) {
        window.dispatchEvent(new Event('classy-server'))
      }
      if (input.action === 'use') onClose?.()
      else if (result) {
        const added = input.action === 'save' && result.list.find(url => !data?.list.includes(url))
        setChoice(added || (result.list.includes(choice) ? choice : result.selected))
        setData(result)
        edit()
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      setError(message.startsWith('Host: ') ? message.slice(6) : 'Couldn’t manage servers. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => { void run({ action: 'list' }) }, [])

  function done() {
    if (choice && choice !== data?.selected) void run({ action: 'use', url: choice })
    else if (onClose) onClose()
    else void run({ action: 'close' })
  }

  useEffect(() => {
    if (onClose) return
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || busy) return
      if (editing) edit()
      else void run({ action: 'close' })
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  })

  // Trap focus immediately. Reveal the panel only once the list determines its height.
  if (onClose && !data && !error) {
    return (
      <DialogContent
        aria-busy="true"
        aria-describedby={undefined}
        showCloseButton={false}
        className="bg-transparent p-0 text-center shadow-none ring-0 data-open:animate-none"
      >
        <DialogTitle className="animate-in fade-in fill-mode-both text-sm font-normal [animation-delay:300ms]">
          Loading servers…
        </DialogTitle>
      </DialogContent>
    )
  }

  const Title = onClose ? DialogTitle : 'h1'
  const Description = onClose ? DialogDescription : 'p'
  const title = editing ? (editing.action === 'save' ? 'Add server' : 'Rename server') : 'Manage servers'
  const content = (
    <>
      <DialogHeader className="text-left">
        <Title className="text-base font-semibold tracking-tight">{title}</Title>
        <Description className="text-sm text-muted-foreground">
          {editing ? 'The name is only used on this device.' : 'Choose a server or add your own.'}
        </Description>
      </DialogHeader>
      {editing ? (
        <ServerForm draft={editing} busy={busy} error={error} change={edit} save={run} cancel={() => edit()} />
      ) : (
        <>
          {data ? (
            <RadioGroup aria-label="Servers" value={choice} disabled={busy}
              onValueChange={value => { setChoice(value); setError('') }}
              className="max-h-[50svh] min-w-0 gap-0.5 overflow-y-auto">
              {data.list.map(url => (
                <ServerRow key={url} url={url} data={data} busy={busy} rename={edit}
                  remove={() => void run({ action: 'remove', url })} />
              ))}
            </RadioGroup>
          ) : !error ? <p role="status">Loading servers…</p> : null}
          {data && children}
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          <DialogFooter className="mt-auto flex-row">
            {data ? (
              <Button variant="outline" disabled={busy} onClick={() => edit({ action: 'save', url: '', name: '' })}>
                <Plus />Add server
              </Button>
            ) : error && <Button variant="outline" disabled={busy} onClick={() => void run({ action: 'list' })}>Retry</Button>}
            <Button className="ml-auto" disabled={busy} onClick={done}>{choice && choice !== data?.selected ? 'Switch server' : 'Done'}</Button>
          </DialogFooter>
        </>
      )}
    </>
  )

  if (!onClose) return <section className="flex min-h-screen flex-col gap-4 p-4">{content}</section>
  return (
    <DialogContent showCloseButton={!busy}
      onEscapeKeyDown={event => {
        if (busy || editing) {
          event.preventDefault()
          if (!busy) edit()
        }
      }}
      onInteractOutside={event => { if (busy || editing) event.preventDefault() }}>
      {content}
    </DialogContent>
  )
}
