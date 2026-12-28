// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useSidebar } from '@/components/ui/sidebar'
import { useDetailsPanel } from '@/features/workspace/page/document-layout'
import { useSearch } from '@/features/workspace/search-dialog'
import { WorkspaceSidebars } from '@/features/workspace/sidebars'

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

function panels() {
  return renderHook(() => {
    const left = useSidebar()
    const right = useDetailsPanel('details', true)
    const command = useSearch(true, []).matches.find(c => c.label === 'Toggle focus mode')!
    return { left, right, command, visible: [left.open, right.open] }
  }, { wrapper: ({ children }) => <WorkspaceSidebars storageKey="sidebar">{children}</WorkspaceSidebars> }).result
}

it.each([[true, true], [true, false], [false, true], [false, false]])(
  'restores the saved layout (%s, %s) and tab without persisting focus mode', (left, right) => {
    localStorage.setItem('sidebar', String(left))
    localStorage.setItem('details', String(right))
    const state = panels()
    act(() => state.current.right.select('comments'))
    expect(state.current.visible).toEqual([left, right])
    expect(state.current.command).not.toHaveProperty('shortcut')
    act(() => state.current.command.run())
    expect(state.current.visible).toEqual([false, false])
    expect(localStorage.getItem('sidebar')).toBe(String(left))
    expect(localStorage.getItem('details')).toBe(String(right))
    act(() => state.current.command.run())
    expect(state.current.visible).toEqual([left, right])
    expect(state.current.right.tab).toBe('comments')
  })

it('leaves focus mode when either panel is explicitly requested', () => {
  const state = panels()
  act(() => state.current.command.run())
  act(() => state.current.right.show('comments'))
  expect(state.current.visible).toEqual([true, true])
  act(() => state.current.command.run())
  act(() => state.current.left.toggleSidebar())
  expect(state.current.visible).toEqual([true, true])
})
