import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { resolve } from 'node:path'

const port = Number(process.argv[2] ?? 3210)
if (!Number.isInteger(port) || port < 1024 || port > 65534)
  throw new Error('Expected a port from 1024 to 65534')
const root = resolve('.data/local')
mkdirSync(root, { recursive: true, mode: 0o700 })
const keyFile = resolve(root, 'secret')
if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(48).toString('hex'), { flag: 'wx', mode: 0o600 })
const secret = readFileSync(keyFile, 'utf8')
if (!/^[a-f0-9]{96}$/.test(secret)) throw new Error('Invalid local secret in ' + keyFile)

const origin = 'http://127.0.0.1:' + port
const settings: Record<string, string | undefined> = {}
for (const file of ['.env', '.env.local']) {
  if (existsSync(file)) Object.assign(settings, parseEnv(readFileSync(file, 'utf8')))
}
const providers: Record<string, string> = {}
for (const key of [
  'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET',
  'EMAIL_PROVIDER', 'EMAIL_FROM', 'RESEND_API_KEY',
  'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_SECURE',
]) {
  const value = (process.env[key] ?? settings[key])?.trim()
  if (value) providers[key] = key === 'EMAIL_PROVIDER' ? value.toLowerCase() : value
}
const systemKeys = new Set(['HOME', 'PATH', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT', 'USERPROFILE'])
for (const key of Object.keys(process.env)) {
  if (!systemKeys.has(key.toUpperCase())) delete process.env[key]
}
Object.assign(process.env, {
  ...providers,
  NODE_ENV: 'development',
  CLASSY_VOLUME: root,
  HOST: '127.0.0.1',
  PORT: process.argv[3] ?? String(port),
  COLLAB_WS_PORT: String(port + 1),
  BETTER_AUTH_URL: origin,
  BETTER_AUTH_SECRET: secret,
  COLLAB_TOKEN_SECRET: randomBytes(48).toString('hex'),
  COLLAB_INTERNAL_SECRET: randomBytes(48).toString('hex'),
})

const { listening } = await import('../../apps/server/src/start')
await listening
if (process.send) {
  process.once('disconnect', () => process.kill(process.pid, 'SIGTERM'))
  process.send('ready')
}

console.log('Classy is running at ' + origin)
