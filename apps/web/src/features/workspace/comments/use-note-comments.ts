import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import type { CommentDraft, CommentThread, Note, WorkspaceUser } from '@/lib/workspace/types'
import { loadComments } from '@/lib/comments/api'
import { getHttpErrorDisplay } from '@/lib/http'
import { queryKeys } from '@/lib/query'
import { isOptimisticNoteId } from '@/lib/workspace/optimistic'
import {
  applyChange, commitChange, preserveCommentClientIds, sendChange,
  type CommentChange, type Submission,
} from './changes'

type CommentState = {
  activeThreadId: string | null
  draft: CommentDraft | null
  setActiveThreadId: (threadId: string | null) => void
  setDraft: (draft: CommentDraft | null) => void
}

type UseNoteCommentsInput = {
  note: Pick<Note, 'id' | 'deletedAt'> | null
  state: CommentState
  user: WorkspaceUser
  workspaceId: string
}

const writes = ['comment-write'] as const
const empty: CommentThread[] = []

export function useNoteComments({ note, state, user, workspaceId }: UseNoteCommentsInput) {
  const client = useQueryClient()
  const noteId = note?.id ?? ''
  const enabled = Boolean(workspaceId && noteId && !note?.deletedAt && !isOptimisticNoteId(noteId))
  const key = queryKeys.noteComments(workspaceId, noteId)
  const current = useRef({ state, noteId, workspaceId })
  useLayoutEffect(() => { current.current = { state, noteId, workspaceId } })

  const query = useQuery({
    enabled, queryKey: key,
    queryFn: async () => (await loadComments(workspaceId, noteId)).threads,
    structuralSharing: preserveCommentClientIds,
  })
  const pending = useMutationState({
    filters: { mutationKey: writes, status: 'pending' },
    select: mutation => mutation.state.variables as Submission,
  })
  const threads = useMemo(() => enabled ? pending.reduce((items, input) =>
    input.workspaceId === workspaceId && input.noteId === noteId && input.user.id === user.id
      ? applyChange(items, input) : items, query.data ?? empty)
    : empty, [enabled, pending, query.data, noteId, workspaceId, user.id])

  const { mutateAsync } = useMutation({
    mutationKey: [...writes, workspaceId, noteId, user.id],
    scope: { id: `comments:${workspaceId}:${noteId}` },
    mutationFn: sendChange,
    onSuccess: async (saved, input) => {
      const queryKey = queryKeys.noteComments(input.workspaceId, input.noteId)
      await client.cancelQueries({ queryKey })
      client.setQueryData<CommentThread[]>(queryKey, items => commitChange(items ?? [], input, saved))

      const view = current.current
      if (view.noteId !== input.noteId || view.workspaceId !== input.workspaceId) return
      const { change } = input
      const active = view.state.activeThreadId
      if (change.kind === 'create' && saved && view.state.draft === change.draft) {
        view.state.setDraft(null)
        view.state.setActiveThreadId(saved.id)
      } else if (change.kind === 'resolve' && change.resolved && active === change.threadId) {
        view.state.setActiveThreadId(null)
      } else if (change.kind === 'delete' && active &&
        !client.getQueryData<CommentThread[]>(queryKey)?.some(thread => thread.id === active)) {
        view.state.setActiveThreadId(null)
      }
    },
    onError: error => {
      toast.error('Couldn’t save comment', { description: getHttpErrorDisplay(error).description })
    },
    onSettled: (_saved, _error, input) => {
      void client.invalidateQueries({ queryKey: queryKeys.noteComments(input.workspaceId, input.noteId) })
    },
  })

  const submit = useCallback(async (change: CommentChange) => {
    if (!enabled) return false
    try {
      await mutateAsync({
        change, user, workspaceId, noteId,
        clientId: `temp-comment-${crypto.randomUUID()}`, now: new Date().toISOString(),
      })
      return true
    } catch {
      // The composer owns the text until the request succeeds.
      return false
    }
  }, [enabled, mutateAsync, user, workspaceId, noteId])

  return { query, threads, submit }
}
