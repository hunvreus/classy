// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { ThreadCard } from '@/features/workspace/comments/thread-card'
import { pending } from '../pending'

afterEach(cleanup)

it('keeps a failed comment for retry, ignores IME confirmation, and clears only after success', async () => {
  const buffer = { current: '' }
  const attempt = pending<boolean>()
  const submit = vi.fn().mockReturnValueOnce(attempt.promise).mockResolvedValue(true)
  render(<ThreadCard
    thread={null} canComment resolved={false} replyBuffer={buffer}
    user={{ id: '1', name: 'Sam', handle: 'sam', image: null, email: null }}
    onSubmit={submit} onResolve={vi.fn()} onReopen={vi.fn()} onEditMessage={vi.fn()}
    onDeleteMessage={vi.fn()} onClose={vi.fn()}
  />)
  const field = screen.getByRole<HTMLTextAreaElement>('textbox')
  fireEvent.change(field, { target: { value: 'My reply' } })
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
  expect(submit).not.toHaveBeenCalled()
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(submit).toHaveBeenCalledExactlyOnceWith('My reply')
  expect(field.disabled).toBe(true)
  await act(async () => { attempt.resolve(false) })
  expect(field.value).toBe('My reply')
  expect(buffer.current).toBe('My reply')
  expect(field.disabled).toBe(false)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reply' })) })
  expect(field.value).toBe('')
  expect(buffer.current).toBe('')
})
