// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useNoteMode } from '@/features/workspace/page/note-mode'
import { defaultEditorPreferences } from '@/lib/user/config'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

function mode({ user = 'a', note = 'first', visual = true }) {
  return useNoteMode(user, note, { ...defaultEditorPreferences.previews, markdown: visual })
}

it('remembers the mode per user and note while untouched notes follow the default', () => {
  const { result, rerender, unmount } = renderHook(mode, { initialProps: {} })
  act(() => result.current.select(false))
  expect(result.current.previews.markdown).toBe(false)
  rerender({ note: 'second' })
  expect(result.current.previews.markdown).toBe(true)
  rerender({ note: 'second', visual: false })
  expect(result.current.previews.markdown).toBe(false)
  rerender({ user: 'b' })
  expect(result.current.previews.markdown).toBe(true)
  unmount()
  expect(renderHook(mode, { initialProps: {} }).result.current.previews.markdown).toBe(false)
})

it('switches modes in memory when browser storage is unavailable', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
  const { result } = renderHook(mode, { initialProps: {} })
  act(() => result.current.select(false))
  expect(result.current.previews.markdown).toBe(false)
})
