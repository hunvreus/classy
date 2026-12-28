import { describe, expect, it } from 'vitest'

import { onboardingRedirectHref } from '@/lib/onboarding/navigation'

describe('onboarding navigation', () => {
  it('preserves search and hash when redirecting into onboarding', () => {
    expect(onboardingRedirectHref({
      hash: 'members',
      pathname: '/settings/workspaces/workspace_1',
      searchStr: '?tab=access',
    })).toBe('/settings/workspaces/workspace_1?tab=access#members')
  })
})
