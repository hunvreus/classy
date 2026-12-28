import { expect, it } from 'vitest'
import { deployment } from '@/lib/deployment'
import { landingHref, landingSearch } from '@/lib/workspace/landing'

it('keeps normal landing URLs untouched without a deployment extension', () => {
  expect(landingSearch({ view: 'custom' })).toEqual({})
  expect(landingHref('/team?open=true#section', { view: 'custom' })).toBe('/team?open=true#section')
})

it('only forwards deployment-approved fields through the workspace landing', () => {
  deployment.landingSearch = (input): Record<string, string> => (input.view === 'custom' ? { view: 'custom' } : {})
  try {
    expect(landingHref('/team?open=true#section', { view: 'custom', next: 'other' })).toBe(
      '/team?open=true&view=custom#section',
    )
    expect(landingHref('/team', { view: ['custom'] })).toBe('/team')
  } finally {
    delete deployment.landingSearch
  }
})
