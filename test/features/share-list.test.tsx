// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import { ShareList } from '@/features/workspace/share/share-list'

afterEach(cleanup)

it('lets a manager remove an inactive share while workspace access takes precedence', async () => {
  const remove = vi.fn()
  const entry = {
    kind: 'share', id: 'u', email: 'user@example.org', name: 'Alex', handle: null,
    image: null, accessLevel: 'view', ignored: true,
  } as const
  render(<TooltipProvider>
    <ShareList entries={[entry]} saving={false} ignoredCount={1} showIgnored
      onAccessLevelChange={vi.fn()} onRemove={remove} onShowIgnored={vi.fn()} />
  </TooltipProvider>)
  const access = screen.getByRole<HTMLButtonElement>('button', { name: 'Can view' })
  expect(access.disabled).toBe(false)
  fireEvent.keyDown(access, { key: 'Enter' })
  const menu = await screen.findByRole('menu')
  expect(menu.textContent).toContain('Workspace access')
  expect(screen.queryByRole('menuitemradio')).toBeNull()
  fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
  expect(remove).toHaveBeenCalledWith(entry)
})
