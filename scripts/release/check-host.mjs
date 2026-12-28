import { pathToFileURL } from 'node:url'

async function read(origin, path) {
  const url = new URL('/api/navigation/' + path, origin)
  const response = await fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  })
  if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    throw new Error(`Expected sign-in JSON from ${url}, received HTTP ${response.status}`)
  }
  const body = await response.arrayBuffer()
  if (body.byteLength > 4096) throw new Error('Sign-in options exceed the desktop limit')
  return JSON.parse(new TextDecoder().decode(body))
}

export async function checkHost(origin) {
  if (await read(origin, 'session') !== null) throw new Error('Expected an anonymous session')
  const methods = await read(origin, 'auth-methods')
  const values = [methods?.email, methods?.github, methods?.google]
  if (!values.every(value => typeof value === 'boolean') || !values.some(Boolean)) {
    throw new Error('Missing or disabled desktop sign-in methods')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await checkHost(process.argv[2] ?? 'https://app.classy.md')
}
