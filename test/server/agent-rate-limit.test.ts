import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '@/server/api-error'
import { AGENT_RATE_LIMIT_MAX, checkAgentRateLimit, resetAgentRateLimitsForTest } from '@/server/agents/service'

function expectRateLimited(tokenId: string, retryAfter: string) {
  let caught: unknown
  try {
    checkAgentRateLimit(tokenId)
  } catch (error) {
    caught = error
  }

  expect(caught).toBeInstanceOf(ApiError)
  expect((caught as ApiError).status).toBe(429)
  expect((caught as Error).message).toBe('Rate limit exceeded')
  expect((caught as ApiError).headers).toEqual({ 'Retry-After': retryAfter })
}

describe('agent rate limits', () => {
  beforeEach(() => {
    resetAgentRateLimitsForTest()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-15T00:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
    resetAgentRateLimitsForTest()
  })

  it('enforces the per-token threshold and returns retry headers until the window resets', () => {
    for (let i = 0; i < AGENT_RATE_LIMIT_MAX; i += 1) {
      expect(() => checkAgentRateLimit('token_1')).not.toThrow()
    }

    expectRateLimited('token_1', '60')

    vi.setSystemTime(new Date('2026-06-15T00:00:30.000Z'))
    expectRateLimited('token_1', '30')

    vi.setSystemTime(new Date('2026-06-15T00:01:00.000Z'))
    expect(() => checkAgentRateLimit('token_1')).not.toThrow()
  })

  it('keeps buckets isolated by token id', () => {
    for (let i = 0; i < AGENT_RATE_LIMIT_MAX; i += 1) {
      checkAgentRateLimit('token_1')
    }

    expectRateLimited('token_1', '60')
    expect(() => checkAgentRateLimit('token_2')).not.toThrow()
  })
})
