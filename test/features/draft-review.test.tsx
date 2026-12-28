// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useDraftReview } from '@/features/workspace/editor/draft-review'

afterEach(cleanup)

function mount() {
  const controller = new AbortController()
  let result: Promise<string | null>
  function Editor() {
    const { dialog, review } = useDraftReview()
    return <>
      <button onClick={() => { result = review(controller.signal)('Server', 'Mine') }}>Review</button>
      {dialog}
    </>
  }
  render(<Editor />)
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  return { controller, result: result! }
}

it('returns only the explicitly chosen version', async () => {
  const { result } = mount()
  expect((screen.getByLabelText('Current document') as HTMLTextAreaElement).readOnly).toBe(true)
  fireEvent.change(screen.getByLabelText('Your offline copy'), { target: { value: 'Both' } })
  fireEvent.click(screen.getByRole('button', { name: 'Publish edited copy' }))
  expect(await result).toBe('Both')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each([['Keep current', 'Server'], ['Later', null]])('resolves %s', async (action, expected) => {
  const { result } = mount()
  fireEvent.click(screen.getByRole('button', { name: action }))
  expect(await result).toBe(expected)
})

it('releases a pending review without publishing when switching notes', async () => {
  const { controller, result } = mount()
  act(() => controller.abort())
  expect(await result).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps an invalid draft available for editing and explains how to publish it', async () => {
  const { result } = mount()
  const field = screen.getByLabelText('Your offline copy')
  const publish = screen.getByRole('button', { name: 'Publish edited copy' })
  fireEvent.change(field, { target: { value: 'a'.repeat(128_001) } })
  fireEvent.click(publish)
  expect(screen.getByRole('alert').textContent).toContain('128,000')
  expect(field.getAttribute('aria-invalid')).toBe('true')
  fireEvent.change(field, { target: { value: 'smaller' } })
  fireEvent.click(publish)
  expect(await result).toBe('smaller')
})
