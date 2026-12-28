import { QueryClient } from '@tanstack/react-query'
import { expect, it } from 'vitest'

import { applyUserEventInvalidation } from '@/lib/user/events'
import { queryKeys } from '@/lib/query'

it('invalidates workspace import history for import events', () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData(queryKeys.workspaceImports('workspace-1'), { imports: [] })
  queryClient.setQueryData(queryKeys.workspaceImports('workspace-2'), { imports: [] })

  applyUserEventInvalidation(queryClient, JSON.stringify({
    type: 'imports.invalidate',
    userId: 'user-1',
    workspaceId: 'workspace-1',
  }))

  expect(queryClient.getQueryState(queryKeys.workspaceImports('workspace-1'))?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(queryKeys.workspaceImports('workspace-2'))?.isInvalidated).toBe(false)
})
