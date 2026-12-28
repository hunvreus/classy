const STORAGE_KEY = 'classy-perf'
const SESSION_KEY = 'classy-perf-session'
const PREFIX = 'classy'

type PerfDetail = Record<string, unknown>
type PerfLogEntry = {
  name: string
  payload: PerfDetail
  time: string
}

const marks = new Map<string, number>()
const logEntries: Array<PerfLogEntry> = []

function perfEnabled() {
  if (typeof window === 'undefined') {
    return false
  }

  if (import.meta.env.VITE_CLASSY_PERF === '1') {
    return true
  }

  try {
    const param = new URLSearchParams(window.location.search).get('classy_perf')
    if (param === '1') {
      window.sessionStorage.setItem(SESSION_KEY, '1')
      return true
    }

    if (param === '0') {
      window.sessionStorage.removeItem(SESSION_KEY)
      return false
    }

    return window.localStorage.getItem(STORAGE_KEY) === '1' || window.sessionStorage.getItem(SESSION_KEY) === '1'
  } catch {
    return false
  }
}

export function markPerf(name: string, detail?: PerfDetail) {
  if (!perfEnabled()) {
    return
  }

  const now = performance.now()
  marks.set(name, now)
  try {
    performance.mark(markName(name))
  } catch {
    // Perf diagnostics must never affect the app path being measured.
  }
  log(name, detail, now)
}

export function measurePerf(name: string, start: string, detail?: PerfDetail) {
  if (!perfEnabled()) {
    return
  }

  const startTime = marks.get(start)
  if (startTime === undefined) {
    markPerf(name, detail)
    return
  }

  const now = performance.now()
  marks.set(name, now)
  try {
    performance.mark(markName(name))
    performance.measure(measureName(start, name), markName(start), markName(name))
  } catch {
    // Perf diagnostics must never affect the app path being measured.
  }
  log(name, { ...detail, durationMs: Math.round(now - startTime) }, now)
}

export async function timePerf<T>(
  name: string,
  detail: PerfDetail | undefined,
  action: () => Promise<T>,
) {
  if (!perfEnabled()) {
    return action()
  }

  const start = `${name}.start`
  markPerf(start, detail)

  try {
    const result = await action()
    measurePerf(`${name}.done`, start, detail)
    return result
  } catch (error) {
    measurePerf(`${name}.error`, start, {
      ...detail,
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
}

function markName(name: string) {
  return `${PREFIX}:${name}`
}

function measureName(start: string, end: string) {
  return `${PREFIX}:${start}->${end}`
}

function log(name: string, detail: PerfDetail | undefined, now: number) {
  const payload = {
    ...detail,
    atMs: Math.round(now),
  }

  logEntries.push({ name, payload, time: new Date().toISOString() })
  logEntries.splice(0, Math.max(0, logEntries.length - 200))

  try {
    document.documentElement.dataset.classyPerfLog = JSON.stringify(logEntries)
  } catch {
    // Perf diagnostics must never affect the app path being measured.
  }

  console.info(`[perf] ${name} ${JSON.stringify(payload)}`)
}
