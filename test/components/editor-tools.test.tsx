// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { lazyTool } from '@/features/workspace/editor/lazy-tool'
import { pending } from '../pending'

afterEach(cleanup)

it('shows the latest props when a widget finishes loading', async () => {
  const Widget = ({ label }: { label: string }) => <span>{label}</span>
  const request = pending<typeof Widget>()
  const Tool = lazyTool(() => request.promise, 'Unavailable')
  const { rerender } = render(<Tool label="first" />)
  rerender(<Tool label="latest" />)
  await act(async () => { request.resolve(Widget) })
  expect(screen.getByText('latest')).toBeTruthy()
})

it('keeps edits mounted after a failed widget download', async () => {
  const Tool = lazyTool(async () => { throw new Error('offline') }, 'Unavailable')
  render(<><input aria-label="Draft" /><Tool /></>)
  const draft = screen.getByLabelText('Draft') as HTMLInputElement
  fireEvent.change(draft, { target: { value: 'unsaved' } })
  expect((await screen.findByRole('alert')).textContent).toBe('Unavailable')
  expect(screen.getByLabelText('Draft')).toBe(draft)
  expect(draft.value).toBe('unsaved')
})

it('ignores a failed picker import after closing or switching notes', async () => {
  const request = pending<() => null>()
  const failed = vi.fn()
  const Tool = lazyTool(() => request.promise, failed)
  const { unmount } = render(<Tool />)
  unmount()
  await act(async () => { request.reject(new Error('offline')) })
  expect(failed).not.toHaveBeenCalled()
})

it('dismisses a pending picker on input and allows it to reopen', async () => {
  const Picker = ({ close }: { close: () => void }) => <button onClick={close}>Choose</button>
  const request = pending<typeof Picker>()
  const Tool = lazyTool(() => request.promise, 'Unavailable', props => props.close())
  function Editor() {
    const [open, show] = useState(true)
    return <>
      <button onClick={() => show(true)}>Open</button>
      <input aria-label="Editor" />
      {open && <Tool close={() => show(false)} />}
    </>
  }
  render(<Editor />)
  const editor = screen.getByLabelText('Editor')
  editor.focus()
  fireEvent.keyDown(editor, { key: 'x' })
  await act(async () => { request.resolve(Picker) })
  expect(screen.queryByText('Choose')).toBeNull()
  expect(document.activeElement).toBe(editor)
  fireEvent.click(screen.getByText('Open'))
  fireEvent.keyDown(screen.getByText('Choose'), { key: 'ArrowDown' })
  expect(screen.getByText('Choose')).toBeTruthy()
})
