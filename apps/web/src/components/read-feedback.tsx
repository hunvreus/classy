import type { ReactNode } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'

import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { TableCell, TableRow } from '@/components/ui/table'
import { getHttpErrorDisplay, HttpError } from '@/lib/http'

export type ReadState = Pick<UseQueryResult, 'error' | 'isPending' | 'isFetching' | 'refetch'>

type ReadFeedbackProps = {
  emptyMedia?: ReactNode
  colSpan?: number
} & ({ query: ReadState; emptyTitle?: string } | { query?: never; emptyTitle: string })

// Render alongside cached items so a failed refresh doesn't unmount them.
export function ReadFeedback({ query, emptyTitle, emptyMedia, colSpan }: ReadFeedbackProps) {
  const failure = query?.error ? getHttpErrorDisplay(query.error) : null
  if (!failure && !query?.isPending && !emptyTitle) return null

  const feedback = query?.isPending ? (
    <div role="status" aria-busy="true" className="p-4 text-center text-sm text-muted-foreground">Loading…</div>
  ) : (
    <Empty role={failure ? 'alert' : 'status'} className="p-4 [overflow-wrap:anywhere]">
      <EmptyHeader>
        {!failure && emptyMedia}
        <EmptyTitle className={failure ? undefined : 'font-normal text-muted-foreground'}>{failure?.title ?? emptyTitle}</EmptyTitle>
        {failure && (
          <EmptyDescription>
            {failure.description}
            {failure.requestId ? ` Request ID: ${failure.requestId}` : null}
          </EmptyDescription>
        )}
      </EmptyHeader>
      {failure && query && (failure.retryable || !(query.error instanceof HttpError)) && (
        <EmptyContent className="flex-row justify-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={query.isFetching}
            aria-busy={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Try again
          </Button>
        </EmptyContent>
      )}
    </Empty>
  )

  if (!colSpan) return feedback
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={colSpan} className="whitespace-normal">{feedback}</TableCell>
    </TableRow>
  )
}
