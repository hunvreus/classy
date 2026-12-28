// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { ReadFeedback } from '@/components/read-feedback'
import { HttpError } from '@/lib/http'

afterEach(cleanup)

it('only presents empty content after a successful read', () => {
  const query = { isPending: false, isFetching: false, error: null, refetch: vi.fn() }
  const { rerender } = render(<ReadFeedback query={{ ...query, isPending: true }} emptyTitle="No items" />)
  expect(screen.getByRole('status').getAttribute('aria-busy')).toBe('true')
  expect(screen.queryByText('No items')).toBeNull()

  const denied = { ...query, error: new HttpError(403, 'private detail') }
  rerender(<ReadFeedback query={denied} emptyTitle="No items" />)
  expect(screen.getByRole('alert').textContent).toContain('Access denied')
  expect(screen.getByText('Access denied').classList.contains('text-muted-foreground')).toBe(false)
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByText('No items')).toBeNull()

  rerender(<ReadFeedback query={query} emptyTitle="No items" />)
  expect(screen.getByText('No items').classList.contains('text-muted-foreground')).toBe(true)
  expect(screen.getByText('No items').closest('[data-slot="empty"]')).toBeTruthy()
})

it('gives locally filtered lists and tables the same muted empty result', () => {
  const { rerender } = render(<ReadFeedback emptyTitle="No matching shortcuts" />)
  const title = screen.getByText('No matching shortcuts')
  expect(title.classList.contains('font-normal')).toBe(true)
  expect(title.classList.contains('text-muted-foreground')).toBe(true)
  expect(screen.getByRole('status').closest('td')).toBeNull()

  rerender(
    <table><tbody>
      <ReadFeedback colSpan={5} emptyTitle="No matching members or invites" />
    </tbody></table>
  )
  expect(screen.getByRole('status').closest('td')?.colSpan).toBe(5)
  expect(screen.getByText('No matching members or invites').className).toBe(title.className)
})

it('hides empty illustrations while loading, after a failure and with results', () => {
  const query = { isPending: false, isFetching: false, error: null, refetch: vi.fn() }
  const props = { emptyTitle: 'Trash is empty.', emptyMedia: <span>Illustration</span> }
  const { rerender } = render(<ReadFeedback {...props} query={query} />)
  expect(screen.getByText('Illustration')).toBeTruthy()
  rerender(<ReadFeedback {...props} query={{ ...query, isPending: true }} />)
  expect(screen.queryByText('Illustration')).toBeNull()
  rerender(<ReadFeedback {...props} query={{ ...query, error: new Error() }} />)
  expect(screen.queryByText('Illustration')).toBeNull()
  rerender(<ReadFeedback {...props} emptyTitle={undefined} query={query} />)
  expect(screen.queryByText('Illustration')).toBeNull()
})

it('keeps cached rows during a retry and never exposes raw server errors', () => {
  const refetch = vi.fn()
  function Results({ busy }: { busy: boolean }) {
    const query = { isPending: false, isFetching: busy, refetch, error: new HttpError(503, 'private detail') }
    return (
      <table><tbody>
        <ReadFeedback query={query} colSpan={2} />
        <tr><td>Cached item</td><td>Ready</td></tr>
      </tbody></table>
    )
  }
  const { rerender } = render(<Results busy={false} />)
  const alert = screen.getByRole('alert')
  expect(alert.closest('td')?.colSpan).toBe(2)
  expect(alert.textContent).not.toContain('private detail')
  const button = screen.getByRole('button', { name: 'Try again' })
  expect(button.getAttribute('data-size')).toBe('sm')
  fireEvent.click(button)
  rerender(<Results busy />)
  expect(button.getAttribute('aria-busy')).toBe('true')
  fireEvent.click(button)
  expect(refetch).toHaveBeenCalledTimes(1)
  expect(screen.getByText('Cached item')).toBeTruthy()
})
