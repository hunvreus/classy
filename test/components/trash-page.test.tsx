// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TrashPage } from '@/features/workspace/trash'
import type { TrashItem } from '@/lib/workspace/types'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, params, ...props }: { children: ReactNode; to: string; params: Record<string, string> } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={to.replace(/\$(\w+)/g, (_, key) => params[key])} {...props}>{children}</a>
  ),
}))

vi.mock('@/components/ui/sidebar', () => ({
  SidebarTrigger: () => <button type="button">Toggle sidebar</button>,
}))

describe('TrashPage', () => {
  afterEach(() => {
    cleanup()
  })

  it('keeps long parent paths separate from the item name', () => {
    const item: TrashItem = {
      deletedAt: '2026-06-16T00:00:00.000Z',
      id: 'file_1',
      kind: 'file',
      name: 'budget.csv',
      path: 'Clients / Acme / Finance / Reports / 2026 / Q2 / Drafts',
      preview: '',
    }

    render(
      <TrashPage
        items={[item]}
        loading={false}
        read={{ error: null, isFetching: false, isPending: false, refetch: vi.fn() }}
        onDeletePermanently={vi.fn()}
        onRestore={vi.fn()}
        workspaceHandle="hunvreus"
      />,
    )

    expect(screen.getByRole('link').getAttribute('href')).toBe('/hunvreus/files/file_1')
    expect(screen.getByTitle(`${item.path} / ${item.name}`)).toBeTruthy()
    expect(screen.getByText(item.path).getAttribute('title')).toBe(item.path)
    expect(screen.getByText(item.name)).toBeTruthy()
  })

  it('renders root trash items without a path separator', () => {
    const item: TrashItem = {
      deletedAt: '2026-06-16T00:00:00.000Z',
      id: 'folder_1',
      kind: 'folder',
      name: 'Root folder',
      path: '',
      preview: '',
    }

    render(
      <TrashPage
        items={[item]}
        loading={false}
        read={{ error: null, isFetching: false, isPending: false, refetch: vi.fn() }}
        onDeletePermanently={vi.fn()}
        onRestore={vi.fn()}
        workspaceHandle="hunvreus"
      />,
    )

    expect(screen.getByTitle(item.name)).toBeTruthy()
    expect(screen.getByText(item.name)).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByText('/')).toBeNull()
  })

  it('keeps note trash rows linkable while preserving path and name text', () => {
    const item: TrashItem = {
      deletedAt: '2026-06-16T00:00:00.000Z',
      id: 'note_1',
      kind: 'note',
      name: 'Roadmap',
      path: 'Projects / Product',
      preview: '',
    }

    render(
      <TrashPage
        items={[item]}
        loading={false}
        read={{ error: null, isFetching: false, isPending: false, refetch: vi.fn() }}
        onDeletePermanently={vi.fn()}
        onRestore={vi.fn()}
        workspaceHandle="hunvreus"
      />,
    )

    expect(screen.getByRole('link', { name: /Projects \/ Product \/ Roadmap/ })).toBeTruthy()
    expect(screen.getByText(item.path).getAttribute('title')).toBe(item.path)
    expect(screen.getByText(item.name)).toBeTruthy()
  })
})
