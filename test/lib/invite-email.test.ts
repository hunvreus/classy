import { describe, expect, it } from 'vitest'

import {
  isValidEmail,
  normalizeInviteEmail,
  parseInviteEmails,
} from '@/lib/invites/email'

describe('invite email helpers', () => {
  it('parses comma-separated addresses and preserves casing by default', () => {
    expect(parseInviteEmails('Ada@example.com, ada@example.com, grace@example.com')).toEqual([
      'Ada@example.com',
      'ada@example.com',
      'grace@example.com',
    ])
  })

  it('normalizes and deduplicates when requested', () => {
    expect(
      parseInviteEmails(' Ada@example.com, ada@example.com, invalid, grace@example.com ', {
        normalize: true,
        validOnly: true,
      }),
    ).toEqual(['ada@example.com', 'grace@example.com'])
  })

  it('validates and normalizes individual addresses', () => {
    expect(normalizeInviteEmail(' Ada@Example.com ')).toBe('ada@example.com')
    expect(isValidEmail('ada@example.com')).toBe(true)
    expect(isValidEmail('not-an-email')).toBe(false)
  })
})
