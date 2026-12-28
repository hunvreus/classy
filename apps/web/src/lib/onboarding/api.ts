import { fetchJson } from '@/lib/http'
import type { OnboardingInput } from '@/lib/onboarding/types'
import type { Profile } from '@/lib/profile/api'

export function saveOnboarding(input: OnboardingInput) {
  return fetchJson<{
    profile: Profile
  }>('/api/onboarding', {
    body: JSON.stringify(input),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
}
