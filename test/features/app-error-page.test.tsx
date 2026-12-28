// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ErrorPage } from '@/features/app/error-page'
import { NotFoundPage } from '@/features/app/not-found-page'
import { InvitePage } from '@/features/auth/invite-page'
import { FolderEmptyState, UnavailableState, WorkspaceEmptyState } from '@/features/workspace/page/content-empty-states'
import { HttpError } from '@/lib/http'

const invalidate = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, ...props }: { children: ReactNode; to: string }) => <a {...props} href={to}>{children}</a>,
  useRouter: () => ({ invalidate }),
}))

vi.mock('@/lib/auth/client', () => ({ authClient: {}, signOut: vi.fn() }))

function expectActions(labels: string[]) {
  const empty = screen.getByRole('heading').closest('[data-slot="empty"]')
  expect(empty).toBeTruthy()
  const row = empty?.querySelector('[data-slot="empty-content"]')
  if (!labels.length) {
    expect(row).toBeNull()
    return
  }
  expect(row?.classList.contains('flex-row')).toBe(true)
  expect(row?.classList.contains('flex-col')).toBe(false)
  const actions = Array.from(row?.querySelectorAll('button, a') ?? [])
  expect(actions.map(action => action.textContent)).toEqual(labels)
  for (const action of actions) expect(action.getAttribute('data-size')).toBe('sm')
}

describe('Page errors and empty states', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    invalidate.mockClear()
  })

  it('renders stable error display metadata and request ids', () => {
    render(<ErrorPage error={new HttpError(503, 'Service unavailable', {
      code: 'unavailable',
      requestId: 'req_test',
    })} />)

    expect(screen.getByRole('heading', { name: 'Service unavailable' })).toBeTruthy()
    expect(screen.getByText('The service is temporarily unavailable. Request ID: req_test')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Go home' }).getAttribute('href')).toBe('/')
  })

  it('shows retry only for retryable errors with a reset callback', () => {
    const reset = vi.fn()

    render(<ErrorPage error={new HttpError(503, 'Service unavailable', { code: 'unavailable' })} reset={reset} />)

    const retry = screen.getByRole('button', { name: 'Try again' })
    expectActions(['Try again', 'Go home'])
    fireEvent.click(retry)
    expect(reset).toHaveBeenCalledTimes(1)
    expect(invalidate).toHaveBeenCalledTimes(1)
  })

  it('does not offer retry for unknown render errors', () => {
    render(<ErrorPage error={new Error('boom')} reset={vi.fn()} />)

    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })
  it.each([
    { page: <NotFoundPage />, labels: ['Go home'] },
    { page: <UnavailableState folderUnavailable />, labels: ['Go home'] },
    { page: <UnavailableState folderUnavailable={false} />, labels: ['Go home'] },
    { page: <FolderEmptyState />, labels: [] },
  ])('uses the same empty layout for page and workspace fallbacks %#', ({ page, labels }) => {
    render(page)
    expectActions(labels)
  })

  it('only offers first note creation when permitted', () => {
    const onCreate = vi.fn()
    const { rerender } = render(<WorkspaceEmptyState />)
    expectActions([])
    expect(screen.getByRole('main').querySelector('[data-slot="empty-icon"][aria-hidden=true]')).toBeTruthy()
    rerender(<WorkspaceEmptyState onCreate={onCreate} />)
    expectActions(['Create your first note'])
    fireEvent.click(screen.getByRole('button', { name: 'Create your first note' }))
    expect(onCreate).toHaveBeenCalledTimes(1)
  })

  it('distinguishes a failed invite read from a wrong account after retry', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ error: 'internal' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ status: 'wrong_account' })))
    render(<InvitePage inviteId="test" />)
    await screen.findByRole('heading', { name: 'Service unavailable' })
    expectActions(['Try again', 'Go home'])
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByRole('heading', { name: 'Wrong account' })
    expectActions(['Sign out', 'Go home'])
  })
})
