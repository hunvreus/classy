import { createFileRoute } from '@tanstack/react-router'
import { preloadNote } from '@/features/workspace/page/note-loader'
import { prefetchNoteRoute } from '@/features/workspace/state/queries'

export const Route = createFileRoute('/_protected/$workspaceHandle/notes/$noteId')({
  beforeLoad: ({ context, params, preload }) => {
    if (preload || !context.workspace || !context.session) return
    prefetchNoteRoute(context.queryClient, context.workspace.id, params.noteId, context.session.user.id)
  },
  loader: ({ context }) => context.workspace ? preloadNote() : undefined,
  component: WorkspaceNotePage,
})

function WorkspaceNotePage() {
  // Marker route: the persistent workspace shell reads this route's params.
  return null
}
