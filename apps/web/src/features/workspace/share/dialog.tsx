import { useState } from 'react'
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { toast } from 'sonner'

import { ReadFeedback } from '@/components/read-feedback'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { inviteRecipients, sendInvites } from '@/lib/invites/batch'
import { queryKeys } from '@/lib/query'
import {
  deleteUserShare, setPublicShare, upsertUserShare,
  type ResourceSharesView, type ShareAccessLevel,
} from '@/lib/shares/api'
import { GeneralAccessSection, ShareDialogFooterActions } from './share-dialog-sections'
import { ShareList } from './share-list'
import { applyEdit, shareEntries, type Edit, type ShareAction, type ShareTarget } from './share-model'
import { useResourceShares } from './use-resource-shares'

type ShareDialogProps = {
  open: boolean
  target: ShareTarget
  onOpenChange: (open: boolean) => void
}

export function ShareDialog({ open, target, onOpenChange }: ShareDialogProps) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      {open && <ShareForm key={JSON.stringify(queryKeys.share(target.workspaceId, target.resourceType, target.resourceId))} target={target} />}
    </Dialog>
  )
}

function ShareForm({ target }: { target: ShareTarget }) {
  const { workspaceId, resourceType, resourceId } = target
  const resource = [workspaceId, resourceType, resourceId] as const
  const queryClient = useQueryClient()
  const queryKey = queryKeys.share(...resource)
  const refresh = () => queryClient.invalidateQueries({ queryKey })
  const query = useResourceShares(target)
  const [showIgnored, setShowIgnored] = useState(false)
  const [action, setAction] = useState<ShareAction>(null)
  const [accessLevel, setAccessLevel] = useState<ShareAccessLevel>('view')
  const [input, setInput] = useState('')
  const [inviteError, setInviteError] = useState<string | null>(null)
  const saving = useIsMutating({ mutationKey: queryKey }) > 0

  const edit = useMutation({
    mutationKey: queryKey,
    mutationFn: async (change: Edit) => {
      if (change.action === 'public') return void await setPublicShare(...resource, change.accessLevel)
      const { entry } = change
      const subject = entry.kind === 'share' ? { granteeId: entry.id } : { inviteId: entry.id }
      if (change.action === 'remove') await deleteUserShare(...resource, subject)
      else await upsertUserShare(...resource, { ...subject, accessLevel: change.accessLevel })
    },
    onSuccess: (_, change) => {
      queryClient.setQueryData<ResourceSharesView>(queryKey, current => current && applyEdit(current, change))
    },
    onSettled: refresh,
  })

  const view = query.data && edit.isPending ? applyEdit(query.data, edit.variables) : query.data
  const entries = view ? shareEntries(view) : []
  const visible = entries.filter(entry => entry.kind !== 'share' || !entry.ignored || showIgnored)

  function closeInvite() {
    setInput('')
    setInviteError(null)
    setAccessLevel('view')
    setAction(null)
  }

  const invite = useMutation({
    mutationKey: queryKey,
    mutationFn: (emails: string[]) => sendInvites(emails, entries, email =>
      upsertUserShare(...resource, { email, accessLevel })),
    onSuccess: ({ failure, ignored }) => {
      if (ignored.length) toast.warning('Skipped addresses that already have access or a pending invite.')
      if (!failure) return closeInvite()
      setInput(failure.remaining)
      setInviteError(failure.message)
    },
    onSettled: refresh,
  })

  function submitInvite() {
    const recipients = inviteRecipients(input)
    if (!recipients.emails) return setInviteError(recipients.error)
    setInviteError(null)
    invite.mutate(recipients.emails)
  }

  async function copyLink() {
    if (!view?.url) return
    try {
      await navigator.clipboard.writeText(view.url)
      toast.success('Link copied.')
    } catch {
      toast.error('Unable to copy link.')
    }
  }

  return (
    <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-[440px]">
      <DialogHeader className="shrink-0">
        <DialogTitle>Share "{target.label}"</DialogTitle>
        <DialogDescription>
          Invite collaborators by email or manage link access. Manage workspace access in{' '}
          <Link hash="members" params={{ workspaceId }} to="/settings/workspaces/$workspaceId">settings</Link>.
        </DialogDescription>
      </DialogHeader>
      <ReadFeedback query={query} />
      {edit.error && <p role="alert" className="text-xs text-destructive">{edit.error.message}</p>}
      {view && (
        <>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto scrollbar scrollbar-thin pr-1">
            <ShareList
              entries={visible}
              saving={saving}
              ignoredCount={entries.length - visible.length}
              showIgnored={showIgnored}
              onAccessLevelChange={(entry, accessLevel) => edit.mutate({ action: 'access', entry, accessLevel })}
              onRemove={entry => edit.mutate({ action: 'remove', entry })}
              onShowIgnored={() => setShowIgnored(true)}
            />
            <GeneralAccessSection
              saving={saving}
              view={view}
              onGeneralAccessChange={accessLevel => edit.mutate({ action: 'public', accessLevel })}
            />
          </div>
          <DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-between sm:justify-between">
            <ShareDialogFooterActions
              accessLevel={accessLevel}
              activeAction={action}
              canCopyLink={Boolean(view.url)}
              canSubmit={!saving && Boolean(input.trim())}
              inviteError={inviteError}
              inviteInput={input}
              inviteSaving={invite.isPending}
              saving={saving}
              onAccessLevelChange={setAccessLevel}
              onCancelInvite={closeInvite}
              onCopyLink={copyLink}
              onInviteInputChange={value => {
                setInviteError(null)
                setInput(value)
              }}
              onOpenShareAction={next => {
                edit.reset()
                setAction(next)
              }}
              onSubmitInvite={submitInvite}
            />
          </DialogFooter>
        </>
      )}
    </DialogContent>
  )
}
