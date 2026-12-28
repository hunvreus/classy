// @vitest-environment jsdom
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { WorkspaceLayout } from '@/features/workspace/page/workspace-layout'
import { loadLastAppPath } from '@/lib/app-navigation'

vi.mock('@/features/workspace/page/workspace', () => ({
  Workspace: (props: { noteId?: string; fileId?: string; folderId?: string; trashView: boolean }) =>
    <output>{props.trashView ? 'trash' : props.noteId ?? props.fileId ?? props.folderId ?? 'empty'}</output>,
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  sessionStorage.clear()
})

function openWorkspace(initial: string) {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  const user = { id: 'author', name: 'Alice', handle: null, email: 'alice@example.org', image: null }
  const root = createRootRoute()
  const guarded = createRoute({ getParentRoute: () => root, id: '_protected' })
  const layout = createRoute({
    getParentRoute: () => guarded,
    path: '$workspaceHandle',
    component: () => <WorkspaceLayout session={{ user }} workspace={{ id: 'workspace', handle: 'team' }} />,
  })
  const children = ['notes/$noteId', 'files/$fileId', 'folders/$folderId', 'trash'].map(path =>
    createRoute({ getParentRoute: () => layout, path }),
  )
  const history = createMemoryHistory({ initialEntries: [initial] })
  const routeTree = root.addChildren([guarded.addChildren([layout.addChildren(children)])])
  const router = createRouter({ routeTree, history })
  render(<RouterProvider router={router} />)
  return router
}

it('keeps only the active entry and remembers the complete path across note, file, folder and trash views', async () => {
  const start = '/team/notes/note?tab=comments#thread'
  const router = openWorkspace(start)
  await screen.findByText('note')
  await waitFor(() => expect(loadLastAppPath()).toBe(start))
  for (const path of ['files/pdf', 'folders/plans', 'trash', 'notes/again']) {
    const href = '/team/' + path
    await act(() => router.navigate({ href }))
    expect(screen.getByRole('status').textContent).toBe(path.split('/').at(-1))
    expect(loadLastAppPath()).toBe(href)
  }
})

it('canonicalizes a renamed workspace without losing search or hash or adding history', async () => {
  const router = openWorkspace('/previous/files/book?page=2#figure')
  await screen.findByText('book')
  const expected = '/team/files/book?page=2#figure'
  await waitFor(() => expect(loadLastAppPath()).toBe(expected))
  expect(router.history.location.href).toBe(expected)
  expect(router.history.length).toBe(1)
})
