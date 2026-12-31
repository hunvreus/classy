import { describe, expect, it, vi } from 'vitest'
import { createApi } from '@/server/http/app'
import { endpoints } from '@/server/http/endpoints'
import { getAuth } from '@/lib/auth'
import { assertUserActive } from '@/server/admin/service'
import { ApiError } from '@/server/api-error'

vi.mock('@/lib/auth', () => ({
  authCookiePrefix: 'classy-auth',
  authMethods: { email: true, github: false, google: false },
  getAuth: vi.fn().mockReturnValue({api:{getSession:vi.fn()},handler:vi.fn()}),
}))
vi.mock('@/server/admin/service', async importOriginal => ({
  ...await importOriginal<typeof import('@/server/admin/service')>(),
  assertUserActive: vi.fn(),
}))

describe('Hono application', () => {
  const api = createApi()
  const auth=getAuth()

  it('mounts each endpoint once and keeps unknown APIs out of the SPA', async () => {
    const paths = endpoints.map(endpoint => endpoint.path)
    expect(new Set(paths).size).toEqual(paths.length)
    expect((await api.request('/api/missing')).status).toBe(404)
    expect((await api.request('/api/user', { method: 'PUT' })).status).toBe(405)
    const discovery = await api.request('/.well-known/agent.json')
    expect(await discovery.json()).toMatchObject({ name: 'Classy', docs: 'https://classy.md/docs/api/agent/' })
  })

  it('advertises this installation without requiring a session', async () => {
    vi.stubEnv('BETTER_AUTH_URL', 'https://notes.example:8443')
    try {
      const origin = 'https://notes.example:8443'
      const manifest = await (await api.request('/.well-known/agent.json')).json()
      expect(manifest.apiBase).toBe(origin + '/api/agent')
      expect(manifest.mcp.url).toBe(origin + '/api/mcp')
      expect((await api.request(manifest.mcp.resourceMetadata)).status).toBe(200)
      const catalog = await api.request('/.well-known/api-catalog')
      expect(catalog.status).toBe(200)
      expect(catalog.headers.get('content-type')).toContain('application/linkset+json')
      expect((await catalog.json()).linkset).toEqual([
        {
          anchor: manifest.apiBase,
          'service-desc': [{ href: origin + '/.well-known/agent.json', type: 'application/json' }],
          'service-doc': [{ href: manifest.docs, type: 'text/html' }],
        },
        {
          anchor: manifest.mcp.url,
          'service-doc': [{ href: manifest.mcp.docs, type: 'text/html' }],
          'service-meta': [{ href: manifest.mcp.resourceMetadata, type: 'application/json' }],
        },
      ])
      for (const path of ['/llms.txt', '/llms-full.txt']) {
        const res = await api.request(path)
        expect(res.headers.get('content-type')).toContain('text/plain')
        const body = await res.text()
        expect(body).toContain(manifest.mcp.url)
        expect(body).toContain(manifest.apiBase + '/me')
        expect(body).toContain(origin + '/.well-known/api-catalog')
        expect(body).toContain(origin + '/settings/connections')
        expect(body.includes(manifest.endpoints.snapshot)).toBe(path === '/llms-full.txt')
      }
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('requires a session for workspace navigation and forwards request IDs', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null)
    const res = await api.request('/api/navigation/workspaces/private')
    expect(res.status).toBe(401)
    expect(res.headers.get('X-Request-Id')).toMatch(/^req_/)
    vi.mocked(getAuth).mockClear()
    expect(await (await api.request('/api/navigation/session')).json()).toBeNull()
    const start = await api.request('/api/navigation/start', { headers: { cookie: 'unrelated=1' } })
    expect(getAuth).not.toHaveBeenCalled()
    expect(start.headers.get('Cache-Control')).toContain('no-store')
    expect(await start.json()).toEqual({ methods: { email: true, github: false, google: false } })
  })

  it('uses an explicit active flag only from a fresh session lookup', async () => {
    vi.mocked(assertUserActive).mockClear()
    const user = { id: 'u', name: 'Ada', email: 'ada@example.com', image: null, handle: 'ada' }
    const active = {
      user: { ...user, createdAt: new Date(), updatedAt: new Date(), emailVerified: true, suspendedAt: null },
      session: { id: 's', token: 'never-return', userId: user.id, createdAt: new Date(), updatedAt: new Date(), expiresAt: new Date() },
    }
    vi.mocked(auth.api.getSession).mockResolvedValue(active)
    const headers = { cookie: 'classy-auth.session_token=test' }
    const response = await api.request('/api/navigation/start', { headers })
    expect(await response.json()).toEqual({ user })
    expect(auth.api.getSession).toHaveBeenCalledWith(expect.objectContaining({ query: { disableCookieCache: true } }))
    expect(assertUserActive).not.toHaveBeenCalled()
    const switched = await api.request('/api/user', { headers: { ...headers, 'X-Classy-Account': 'other' } })
    expect(switched.status).toBe(403)
    expect(await switched.json()).toMatchObject({ code: 'account_changed' })
  })

  it('projects only the user fields required by route guards', async () => {
    const user = { id: 'u', name: 'Ada', email: 'ada@example.com', image: null, handle: 'ada' }
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: { ...user, createdAt: new Date(), updatedAt: new Date(), emailVerified: true },
      session: { id: 's', token: 'never-return', userId: user.id, createdAt: new Date(), updatedAt: new Date(), expiresAt: new Date() },
    })
    for (const [path, cookie] of [
      ['/api/navigation/session', 'classy-auth.session_token=local'],
      ['/api/navigation/start', '__Secure-classy-auth.session_token=hosted'],
    ]) {
      const response = await api.request(path, { headers: { cookie } })
      expect(response.headers.get('Cache-Control')).toContain('no-store')
      expect(assertUserActive).toHaveBeenCalledWith(user.id)
      expect(await response.json()).toEqual({ user })
    }
    vi.mocked(assertUserActive).mockRejectedValueOnce(new ApiError(403, 'User suspended'))
    const blocked = await api.request('/api/navigation/start', { headers: { cookie: 'classy-auth.session_token=test' } })
    expect(blocked.status).toBe(403)
  })
})
