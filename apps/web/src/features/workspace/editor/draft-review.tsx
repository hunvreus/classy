import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { driveText } from '@classy/contracts/drive'
import { FieldError } from '@/components/ui/field'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import type { JournalFailure } from '@/lib/offline/journal'
import { missingAttachment } from '@/lib/offline/attachments'
import type { ReviewDraft, ReviewReason } from '@/lib/offline/drafts'
import { copyToClipboard } from '../notes/export'

const journalMessages: Record<JournalFailure, string> = {
  account: 'Cannot keep an offline copy for this account. Copy your changes before leaving.',
  'other-tab': 'Another tab has unsaved changes. Copy your edits before leaving this tab.',
  storage: 'Offline storage full or unavailable. Copy your changes before leaving.',
}

export function draftNotices(noteId: string) {
  const id = 'draft-' + noteId
  let warning: JournalFailure | null = null
  return {
    journal(problem: JournalFailure | null) {
      if (warning === problem) return
      warning = problem
      if (problem) toast.error(journalMessages[problem], { id, duration: Infinity })
      else toast.dismiss(id)
    },
    storageFull() {
      toast.warning('Storage full. Some content may be unavailable offline.', { id: 'offline-cache' })
    },
    retained(retry: () => void) {
      toast.warning('Offline changes retained. Showing a read-only copy.', {
        id, duration: Infinity, action: { label: 'Retry', onClick: retry },
      })
    },
    unsaved(read: () => string | undefined, retry: () => boolean) {
      toast.error('This note is read-only. Your latest edits are only in this tab.', {
        id, duration: Infinity, dismissible: false,
        description: <Button type="button" variant="link" className="h-auto p-0" onClick={() => {
          const text = read()
          if (text !== undefined) void copyToClipboard(text, 'Markdown copied.')
        }}>Copy Markdown</Button>,
        action: { label: 'Retry', onClick(event) {
          if (retry()) return
          event.preventDefault()
          toast.error('Still unable to save. Copy your edits before leaving this tab.')
        } },
      })
    },
    readOnly(review: () => void) {
      toast.warning('This note is read-only. Your offline changes are still on this device.', {
        id, duration: Infinity, action: { label: 'Review', onClick: review },
      })
    },
    dismiss: () => toast.dismiss(id),
  }
}

type Review = {
  current: string
  local: string
  reason?: ReviewReason
  finish: (text: string | null) => void
}

export function useDraftReview() {
  const [request, setRequest] = useState<Review | null>(null)
  const review = useCallback((signal: AbortSignal): ReviewDraft => (current, local, reason) => {
    if (signal.aborted) return Promise.resolve(null)
    return new Promise(resolve => {
      const cancel = () => finish(null)
      const finish = (text: string | null) => {
        signal.removeEventListener('abort', cancel)
        setRequest(null)
        resolve(text)
      }
      signal.addEventListener('abort', cancel)
      setRequest({ current, local, reason, finish })
    })
  }, [])

  return { review, dialog: request && <DraftReview {...request} /> }
}

function DraftReview({ current, local, reason, finish }: Review) {
  const [edited, setEdited] = useState(local)
  const readOnly = reason === 'read-only'
  const unresolved = (reason === 'attachment' && edited.includes(missingAttachment)) || (reason === 'size' && edited === local)
  const error = !readOnly && driveText.safeParse(edited).error?.issues[0]?.message
  return (
    <Dialog open onOpenChange={open => { if (!open) finish(null) }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Review offline changes</DialogTitle>
          <DialogDescription>
            {readOnly
              ? 'This note is read-only. You can copy your changes and keep them on this device.'
              : <>
                {reason === 'attachment' && `An attachment is missing on this device. Replace ${missingAttachment} with a link or remove it and reattach the file after publishing. `}
                {reason === 'size' && 'The server rejected this copy because it was too large. Shorten it before publishing. '}
                {!reason && 'Edit your offline copy to combine both versions. '}
                Keeping the current document discards your offline copy.
              </>}
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-2">
          Current document
          <Textarea readOnly value={current} className="h-40 field-sizing-fixed" />
        </label>
        <label className="grid gap-2">
          Your offline copy
          <Textarea
            readOnly={readOnly}
            value={edited}
            onChange={event => setEdited(event.target.value)}
            className="h-40 field-sizing-fixed"
            aria-invalid={!!error}
            aria-describedby={error ? 'draft-error' : undefined}
          />
        </label>
        {error && <FieldError id="draft-error">{error}</FieldError>}
        <DialogFooter>
          {readOnly ? <Button onClick={() => finish(null)}>Close</Button> : (
            <>
              <Button variant="ghost" onClick={() => finish(null)}>Later</Button>
              <Button variant="outline" onClick={() => finish(current)}>Keep current</Button>
              <Button disabled={!!error || unresolved} onClick={() => finish(edited)}>Publish edited copy</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
