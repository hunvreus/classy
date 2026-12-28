type AppHealth = {
  ok: true
  service: 'app'
  time: string
}

type AppReadiness = {
  checks: Array<{
    error?: string
    name: 'collab' | 'db'
    ok: boolean
  }>
  ok: boolean
  service: 'app'
  time: string
}

type ReadinessDeps = {
  collabUrl?: string | null
  fetch?: typeof fetch
  now?: Date
  query?: () => Promise<unknown>
  timeoutMs?: number
}

export function readAppHealth(now = new Date()) {
  const health: AppHealth = {
    ok: true,
    service: 'app',
    time: now.toISOString(),
  }

  return {
    body: health,
    status: 200,
  }
}

export async function readAppReadiness({
  collabUrl,
  fetch: fetchImpl = fetch,
  now = new Date(),
  query = queryDatabase,
  timeoutMs = 1500,
}: ReadinessDeps = {}) {
  const checks: AppReadiness['checks'] = []
  const resolvedCollabUrl = collabUrl === undefined ? process.env.COLLAB_INTERNAL_URL : collabUrl

  try {
    await query()
    checks.push({ name: 'db', ok: true })
  } catch (error) {
    checks.push({ error: readinessError(error), name: 'db', ok: false })
  }

  if (resolvedCollabUrl) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), timeoutMs)

    try {
      const response = await fetchImpl(new URL('/health', resolvedCollabUrl), {
        cache: 'no-store',
        signal: controller.signal,
      })

      if (response.ok) {
        checks.push({ name: 'collab', ok: true })
      } else {
        checks.push({ error: `HTTP ${response.status}`, name: 'collab', ok: false })
      }
    } catch (error) {
      checks.push({ error: readinessError(error), name: 'collab', ok: false })
    } finally {
      clearTimeout(timeout)
    }
  }

  const body: AppReadiness = {
    checks,
    ok: checks.every((check) => check.ok),
    service: 'app',
    time: now.toISOString(),
  }

  return {
    body,
    status: body.ok ? 200 : 503,
  }
}

async function queryDatabase() {
  const { checkDatabase } = await import('@/db')
  return checkDatabase()
}

function readinessError(error: unknown) {
  if (error instanceof Error) {
    return error.message
  }
  return 'Unknown error'
}
