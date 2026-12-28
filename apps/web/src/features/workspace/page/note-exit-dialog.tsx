import { useBlocker, type ShouldBlockFn } from '@tanstack/react-router'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { hasPendingNoteWork } from '@/lib/pending-work'

const leavingNote: ShouldBlockFn = ({ current, next }) =>
  current.pathname !== next.pathname && hasPendingNoteWork()

export function NoteExitDialog() {
  const navigation = useBlocker({ shouldBlockFn: leavingNote, withResolver: true, enableBeforeUnload: false })
  if (navigation.status !== 'blocked') return null

  return <AlertDialog open onOpenChange={open => { if (!open) navigation.reset() }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
        <AlertDialogDescription>
          This note has changes that haven’t been saved. Leaving now will discard them.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel variant="ghost">Cancel</AlertDialogCancel>
        <AlertDialogAction variant="destructive" onClick={navigation.proceed}>Discard</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
