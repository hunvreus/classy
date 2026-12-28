import { describe, expect, it } from 'vitest'

import { normalizeRedirectTarget } from '@/lib/auth/redirect'

describe('auth redirect normalization', () => {
  it('keeps safe relative paths', () => {
    expect(normalizeRedirectTarget('/hunvreus/notes/note_1?tab=activity#comments')).toBe(
      '/hunvreus/notes/note_1?tab=activity#comments',
    )
  })

  it('converts absolute URLs to relative paths', () => {
    expect(normalizeRedirectTarget('https://example.com/settings/account')).toBe('/settings/account')
  })

  it('rejects protocol-relative and invalid redirects', () => {
    expect(normalizeRedirectTarget('//evil.test')).toBe('/')
    expect(normalizeRedirectTarget('/\\other.test')).toBe('/')
    expect(normalizeRedirectTarget('/\t/other.test')).toBe('/')
    expect(normalizeRedirectTarget('not a url')).toBe('/')
    expect(normalizeRedirectTarget(undefined)).toBe('/')
  })
})
