import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ReadFeedback, type ReadState } from '@/components/read-feedback'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { WorkspaceAccess } from './workspace-access'
import { Plus } from '@/components/icons'
import { SearchInput } from '@/components/search-field'
import {
  createPersonalAgent,
  listPersonalAgents,
  revokePersonalAgent,
  updateConnection,
  type PersonalAgent,
} from '@/lib/agents/api'
import { queryKeys } from '@/lib/query'
import { listWorkspaces } from '@/lib/workspace/settings-api'
import { AGENT_EXPIRY_OPTIONS } from './agent-token-options'
import { SetupGuide } from './setup-guide'
import { ConnectApps } from './connect-apps'
import { reportAgentError } from './action-error'

type Action = { type: 'new' | 'connect' } | { type: 'edit' | 'remove'; item: PersonalAgent }

export function PersonalAgents() {
  const connections = useQuery({ queryKey: queryKeys.personalAgents(), queryFn: listPersonalAgents })
  const [action, setAction] = useState<Action>()
  const [query, setQuery] = useState('')
  const filter = query.trim().toLowerCase()
  const items = connections.data?.agents ?? []
  const rows = items.filter(
    (item) =>
      item.name.toLowerCase().includes(filter) ||
      (!item.oauthClientId && item.tokenPrefix.toLowerCase().includes(filter)),
  )
  return (
    <>
      {(items.length > 0 || query) && (
        <SearchInput
          className="w-full sm:w-56"
          type="search"
          aria-label="Search connections"
          placeholder="Search connections..."
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      <ReadFeedback query={connections} />
      <ConnectionTable
        apps={false}
        rows={rows.filter((item) => !item.oauthClientId)}
        query={connections}
        filtered={!!filter}
        onAction={setAction}
      />
      <ConnectionTable
        apps
        rows={rows.filter((item) => item.oauthClientId)}
        query={connections}
        filtered={!!filter}
        onAction={setAction}
      />
      {action && <ConnectionDialog action={action} close={() => setAction(undefined)} />}
    </>
  )
}

function ConnectionTable({
  apps,
  rows,
  query,
  filtered,
  onAction,
}: {
  apps: boolean
  rows: PersonalAgent[]
  query: ReadState
  filtered: boolean
  onAction: (action: Action) => void
}) {
  const title = apps ? 'Connected applications' : 'API keys'
  const remove = apps ? 'Disconnect' : 'Revoke'
  const empty = apps
    ? filtered
      ? 'No matching applications'
      : 'No connected applications yet'
    : filtered
      ? 'No matching API keys'
      : 'No API keys yet'

  return (
    <section className="@container space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        <div className="flex items-center gap-2">
          <SetupGuide topic={apps ? 'mcp' : 'api'} />
          <Button size="sm" variant="outline" onClick={() => onAction({ type: apps ? 'connect' : 'new' })}>
            <Plus data-icon="inline-start" />
            {apps ? 'Connect app' : 'Create API key'}
          </Button>
        </div>
      </div>
      <div className="overflow-hidden rounded-lg border bg-card">
        <Table aria-label={title}>
          <TableHeader>
            <TableRow className="*:text-muted-foreground">
              <TableHead className="pl-4">{apps ? 'Application' : 'Name'}</TableHead>
              <TableHead className="hidden @2xl:table-cell">Workspaces</TableHead>
              <TableHead className="hidden @2xl:table-cell">Access</TableHead>
              <TableHead className="hidden @2xl:table-cell">Expires</TableHead>
              <TableHead className="hidden @2xl:table-cell">Last used</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!query.isPending && !query.error && !rows.length && (
              <ReadFeedback query={query} colSpan={6} emptyTitle={empty} />
            )}
            {rows.map((item) => {
              const count = item.selectedWorkspaces?.length
              const scope = count == null ? 'All' : String(count)
              const access = item.access === 'view' ? 'Read only' : 'Read and edit'
              const expires = item.expiresAt ? new Date(item.expiresAt).toLocaleDateString() : 'Never'
              const used = item.lastUsedAt ? new Date(item.lastUsedAt).toLocaleDateString() : 'Never'
              return (
                <TableRow key={item.id}>
                  <TableCell className="max-w-48 pl-4 whitespace-normal">
                    <div className="truncate font-medium" title={item.name}>
                      {item.name}
                    </div>
                    {!apps && (
                      <div className="truncate font-mono text-xs text-muted-foreground">
                        {item.tokenPrefix}…
                      </div>
                    )}
                    <div className="text-xs text-muted-foreground @2xl:hidden">
                      {scope} {count === 1 ? 'workspace' : 'workspaces'} · {access}
                      <br />
                      Expires {expires} · Last used {used}
                    </div>
                  </TableCell>
                  {[scope, access, expires, used].map((value, index) => (
                    <TableCell key={index} className="hidden @2xl:table-cell">
                      {value}
                    </TableCell>
                  ))}
                  <TableCell className="w-px pr-4">
                    <div className="flex flex-col gap-1 @lg:flex-row">
                      <Button
                        size="xs"
                        variant="outline"
                        aria-label={'Edit access for ' + item.name}
                        onClick={() => onAction({ type: 'edit', item })}
                      >
                        Edit access
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        className="text-destructive hover:text-destructive"
                        aria-label={remove + ' ' + item.name}
                        onClick={() => onAction({ type: 'remove', item })}
                      >
                        {remove}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}

function ConnectionDialog({ action, close }: { action: Action; close: () => void }) {
  const client = useQueryClient()
  const item = 'item' in action ? action.item : null
  const [name, setName] = useState('')
  const [expiry, setExpiry] = useState('30')
  const [key, setKey] = useState('')
  const [access, setAccess] = useState<'view' | 'edit'>(item?.access ?? 'view')
  const [all, setAll] = useState(Boolean(item && !item.selectedWorkspaces))
  const [selected, setSelected] = useState(item?.selectedWorkspaces ?? [])
  const scopes = action.type === 'new' || action.type === 'edit'
  const spaces = useQuery({ queryKey: queryKeys.workspaces(), queryFn: listWorkspaces, enabled: scopes })
  const save = useMutation({
    mutationFn: async () => {
      const scope = { access, selectedWorkspaces: all ? null : selected }
      if (action.type === 'new')
        return (await createPersonalAgent({ name: name.trim(), expiresInDays: Number(expiry), ...scope }))
          .token
      if (action.type === 'edit') await updateConnection(action.item.id, scope)
      if (action.type === 'remove') await revokePersonalAgent(action.item.id)
      return ''
    },
    onSuccess: (value) => {
      void client.invalidateQueries({ queryKey: queryKeys.personalAgents() })
      if (value) setKey(value)
      else close()
    },
    onError: reportAgentError,
  })
  const disabled =
    save.isPending ||
    (scopes && !all && (!spaces.isSuccess || !selected.length || selected.length > 500)) ||
    (action.type === 'new' && name.trim().length < 2)
  const done = Boolean(key) || action.type === 'connect'
  const remove = item?.oauthClientId ? 'Disconnect' : 'Revoke'
  const title =
    action.type === 'remove'
      ? remove + ' ' + item?.name + '?'
      : action.type === 'connect'
        ? 'Connect app'
        : key
          ? 'Your API key'
          : item
            ? 'Edit access'
            : 'Create API key'
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) close()
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {action.type === 'remove'
              ? 'Access ends immediately.'
              : action.type === 'connect'
                ? 'Start the connection in your AI tool.'
                : key
                  ? 'Save this key in a secret manager. It is shown only once. Never paste it into a chat.'
                  : 'Access is limited by your own permissions and workspace policies.'}
          </DialogDescription>
        </DialogHeader>
        {action.type === 'connect' ? (
          <ConnectApps />
        ) : key ? (
          <Input aria-label="API key" readOnly value={key} onFocus={(e) => e.target.select()} />
        ) : (
          scopes && (
            <form
              id="connection-access"
              onSubmit={(event) => {
                event.preventDefault()
                if (!disabled) save.mutate()
              }}
            >
              <FieldGroup className="gap-5">
                {!item && (
                  <Field>
                    <FieldLabel htmlFor="key-name">Name</FieldLabel>
                    <Input
                      id="key-name"
                      required
                      placeholder="Backup script"
                      disabled={save.isPending}
                      value={name}
                      maxLength={80}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </Field>
                )}
                <div className="space-y-2">
                  <WorkspaceAccess
                    workspaces={spaces.data?.workspaces ?? []}
                    all={all}
                    setAll={setAll}
                    selected={selected}
                    setSelected={setSelected}
                    saving={save.isPending}
                  />
                  {!all && (
                    <ReadFeedback
                      query={spaces}
                      emptyTitle={spaces.data?.workspaces.length ? undefined : 'No workspaces available'}
                    />
                  )}
                </div>
                <FieldSet className="gap-2">
                  <FieldLegend variant="label">Permissions</FieldLegend>
                  <Field orientation="horizontal">
                    <Checkbox id="read-content" checked disabled />
                    <FieldLabel htmlFor="read-content" className="font-normal">
                      Read notes and files (required)
                    </FieldLabel>
                  </Field>
                  <Field orientation="horizontal">
                    <Checkbox
                      id="edit-content"
                      checked={access === 'edit'}
                      disabled={save.isPending}
                      onCheckedChange={(checked) => setAccess(checked === true ? 'edit' : 'view')}
                    />
                    <FieldLabel htmlFor="edit-content" className="font-normal">
                      Create and edit notes and files
                    </FieldLabel>
                  </Field>
                </FieldSet>
                {!item && (
                  <Field>
                    <FieldLabel htmlFor="key-expiry">Expiration</FieldLabel>
                    <Select value={expiry} disabled={save.isPending} onValueChange={setExpiry}>
                      <SelectTrigger id="key-expiry" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {AGENT_EXPIRY_OPTIONS.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                              {opt.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                )}
              </FieldGroup>
            </form>
          )
        )}
        <DialogFooter>
          {key && (
            <Button
              variant="outline"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(key)
                  toast.success('Key copied')
                } catch {
                  toast.error('Select and copy the key manually.')
                }
              }}
            >
              Copy key
            </Button>
          )}
          <Button variant={done ? 'outline' : 'ghost'} disabled={save.isPending} onClick={close}>
            {done ? 'Done' : 'Cancel'}
          </Button>
          {!done && (
            <Button
              variant={action.type === 'remove' ? 'destructive' : 'default'}
              disabled={disabled}
              type={scopes ? 'submit' : 'button'}
              form={scopes ? 'connection-access' : undefined}
              onClick={scopes ? undefined : () => save.mutate()}
            >
              {action.type === 'remove' ? remove : item ? 'Save' : 'Create key'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
