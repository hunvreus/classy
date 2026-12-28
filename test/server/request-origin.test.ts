import { describe, expect, it } from 'vitest'
import { normalizeOrigin } from '@/server/http/origin'

describe('configured web origins', () => {
  it('compares browser origins with the canonical host and port', () => {
    expect(normalizeOrigin('https://APP.classy.test:443/')).toBe('https://app.classy.test')
    expect(normalizeOrigin('http://localhost:3210/')).toBe('http://localhost:3210')
  })

  it.each([undefined, '', 'invalid', 'null', 'data:text/plain,hello'])('rejects missing or opaque origins', value => {
    expect(normalizeOrigin(value)).toBeNull()
  })
})
