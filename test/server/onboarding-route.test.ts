import { beforeEach, describe, expect, it, vi } from 'vitest'
import { endpoint as Route } from '@/server/http/routes/onboarding'
import { requireSession } from '@/server/api'
import { saveOnboardingForUser } from '@/server/onboarding/service'

vi.mock('@/server/api', async () => ({
  ...await vi.importActual<typeof import('@/server/api')>('@/server/api'),
  requireSession: vi.fn(),
}))
vi.mock('@/server/onboarding/service', () => ({ saveOnboardingForUser: vi.fn() }))

const save = vi.mocked(saveOnboardingForUser)
type Handler = (context: { request: Request }) => Promise<Response>
const handlers = Route.handlers as { POST: Handler }

describe('onboarding route', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(requireSession).mockResolvedValue({ user: { id: 'user_1' } } as Awaited<ReturnType<typeof requireSession>>)
  })

  it('rejects unsupported profile steps and extra fields', async () => {
    for (const body of [{ action: 'profile' }, { action: 'complete', extra: true }]) {
      expect((await handlers.POST({ request: request(body) })).status).toBe(400)
    }
    expect(save).not.toHaveBeenCalled()
  })

  it('records completion when finishing setup', async () => {
    save.mockResolvedValueOnce({ profile: {
      id: 'user_1', name: 'User', email: 'user@example.com', handle: null, image: null,
      identities: [], config: { onboarding: { completedAt: '2026-09-30T00:00:00Z' } },
    } })
    const response = await handlers.POST({ request: request({ action: 'complete' }) })
    expect(response.status).toBe(200)
    expect(save).toHaveBeenCalledWith('user_1')
  })

  it('rejects persisted step and dismissal actions', async () => {
    for (const body of [{ step: 'members' }, { action: 'dismiss' }]) {
      const response = await handlers.POST({ request: request(body) })
      expect(response.status).toBe(400)
    }
    expect(save).not.toHaveBeenCalled()
  })
})

function request(body: unknown) {
  return new Request('https://classy.test/api/onboarding', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
}
