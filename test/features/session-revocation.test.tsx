// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { useAppEvents } from '@/hooks/use-app-events'
import { queryKeys } from '@/lib/query'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('closes only the revoked account, clears the view and preserves unsynced drafts', async () => {
  const client = new QueryClient()
  const key = queryKeys.profile()
  client.setQueryData(key, { id: 'user' })
  localStorage.setItem('classy-offline-account', 'user')
  localStorage.setItem('classy-draft-user:note', 'pending')
  const close = vi.fn()
  const source = new EventTarget()
  vi.stubGlobal('EventSource', class { constructor() { return Object.assign(source, { close }) } })
  const signedOut = vi.fn()
  vi.stubGlobal('classySignedOut', signedOut)
  renderHook(() => useAppEvents(), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  })
  function revoke(userId: string) {
    source.dispatchEvent(new MessageEvent('session.revoked', { data: JSON.stringify({ type: 'session.revoked', userId }) }))
  }
  revoke('another')
  expect(close).not.toHaveBeenCalled()
  expect(client.getQueryData(key)).toBeDefined()
  revoke('user')
  await waitFor(() => expect(signedOut).toHaveBeenCalledOnce())
  expect(close).toHaveBeenCalled()
  expect(client.getQueryData(key)).toBeUndefined()
  expect(localStorage.getItem('classy-offline-account')).toBeNull()
  expect(localStorage.getItem('classy-draft-user:note')).toBe('pending')
})
