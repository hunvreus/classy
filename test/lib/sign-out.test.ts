// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { signOut } from '@/lib/auth/client'
import { accountId } from '@/lib/offline/storage'

const { end, error } = vi.hoisted(() => ({ end: vi.fn(), error: vi.fn() }))
vi.mock('better-auth/react', () => ({ createAuthClient: () => ({ signOut: end }) }))
vi.mock('sonner', () => ({ toast: { error } }))

const dismissed = vi.fn()
beforeEach(() => {
  end.mockResolvedValue({ error: null })
  vi.stubGlobal('classySignedOut', dismissed)
  vi.stubGlobal('confirm', vi.fn(() => true))
  localStorage.setItem('classy-offline-account', 'alex')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
  vi.resetAllMocks()
})

it('can sign out with blocked browser storage', async () => {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new DOMException('Denied', 'SecurityError') })
  await signOut('/login')
  expect(end).toHaveBeenCalledOnce()
  expect(dismissed).toHaveBeenCalledOnce()
})

it('finishes signing out if a cache cannot be deleted and retains other accounts’ edits', async () => {
  localStorage.setItem('classy-draft-alex:note', 'pending')
  localStorage.setItem('classy-draft-kai:note', 'other')
  vi.stubGlobal('caches', {
    open: async () => ({ keys: async () => [] }),
    delete: async () => { throw new Error('Unavailable') },
  })
  await signOut('/login')
  expect(window.confirm).toHaveBeenCalledOnce()
  expect(accountId()).toBeNull()
  expect(dismissed).toHaveBeenCalledOnce()
  expect(localStorage.getItem('classy-draft-alex:note')).toBeNull()
  expect(localStorage.getItem('classy-draft-kai:note')).toBe('other')
})

it('keeps the session and pending drafts when the server is unreachable', async () => {
  end.mockRejectedValue(new Error('Network down'))
  localStorage.setItem('classy-draft-alex:note', 'pending')
  await signOut('/login')
  expect(error).toHaveBeenCalledOnce()
  expect(accountId()).toBe('alex')
  expect(localStorage.getItem('classy-draft-alex:note')).toBe('pending')
  expect(dismissed).not.toHaveBeenCalled()
})

it('does not discard drafts when the confirmation is cancelled', async () => {
  vi.stubGlobal('confirm', vi.fn(() => false))
  localStorage.setItem('classy-draft-alex:note', 'pending')
  await signOut('/login')
  expect(end).not.toHaveBeenCalled()
  expect(localStorage.getItem('classy-draft-alex:note')).toBe('pending')
})
