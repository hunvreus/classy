#!/usr/bin/env node
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, writeFileSync, linkSync, unlinkSync, renameSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const usage = 'node ops/setup.mjs docker|worker-local|worker [plan|provision|deploy] [--domain notes.example.org] [--input PRIVATE_FILE] [--dry-run | --health]'
const secrets = ['BETTER_AUTH_SECRET', 'COLLAB_TOKEN_SECRET', 'READINESS_TOKEN']
const auth = ['ACME_EMAIL', 'SUPERADMIN_EMAILS', 'EMAIL_PROVIDER', 'EMAIL_FROM', 'RESEND_API_KEY',
  'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS',
  'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']

function check(ok, message) {
  if (!ok) throw new Error(message)
}

function command(program, args, message, input) {
  const result = spawnSync(program, args, { cwd: root, encoding: 'utf8', input, timeout: 15000 })
  check(result.status === 0, message)
  return result.stdout
}

function privateFile(path) {
  const stat = lstatSync(path)
  check(stat.isFile() && !(stat.mode & 0o077), 'Use a regular private configuration file (chmod 600).')
  return readFileSync(path, 'utf8')
}

function parse(source, allowed) {
  const env = Object.create(null)
  for (const [i, line] of source.split(/\r?\n/).entries()) {
    if (/^\s*(#|$)/.test(line)) continue
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line)
    check(match && !Object.hasOwn(env, match[1]), 'Malformed or repeated setting on line ' + (i + 1))
    const [, key, raw] = match
    check(!allowed || allowed.includes(key), 'Unexpected input setting on line ' + (i + 1))
    const quoted = /^'[^']*'$/.test(raw)
    check(quoted || !/['"$\\#\s]/.test(raw), 'Single-quote special characters on line ' + (i + 1))
    env[key] = quoted ? raw.slice(1, -1) : raw
  }
  return env
}

function validate(env, docker, worker) {
  const requireFields = (...keys) => {
    for (const key of keys) check(env[key]?.trim() && !/replace|example\.com/.test(env[key]), 'Set a valid ' + key)
  }
  const provider = env.EMAIL_PROVIDER || 'none'
  check(['none', 'resend', ...(docker ? ['smtp'] : [])].includes(provider), 'Unsupported EMAIL_PROVIDER for this target.')
  if (provider !== 'none') requireFields('EMAIL_FROM')
  if (provider === 'resend') requireFields('RESEND_API_KEY')
  if (provider === 'smtp') {
    requireFields('SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS')
    check(/^\d+$/.test(env.SMTP_PORT) && +env.SMTP_PORT > 0 && +env.SMTP_PORT <= 65535, 'Check SMTP_PORT.')
  }
  for (const id of ['GITHUB', 'GOOGLE']) {
    if (env[id + '_CLIENT_ID'] || env[id + '_CLIENT_SECRET']) requireFields(id + '_CLIENT_ID', id + '_CLIENT_SECRET')
  }
  check(provider !== 'none' || env.GITHUB_CLIENT_ID || env.GOOGLE_CLIENT_ID, 'Configure GitHub, Google or email sign-in.')
  if (docker) {
    requireFields('ACME_EMAIL')
    check(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(env.ACME_EMAIL), 'Check ACME_EMAIL.')
  }
  if (worker) {
    check(/^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID ?? ''), 'Supply CLOUDFLARE_ACCOUNT_ID.')
    check(/^classy-[a-f0-9]{12}$/.test(env.CLASSY_WORKER ?? ''), 'Check CLASSY_WORKER.')
    check(env.COLLAB_WS_URL === 'wss://' + env.CLASSY_DOMAIN, 'Check COLLAB_WS_URL.')
  }
  if (docker || worker) {
    requireFields('CLASSY_DOMAIN')
    check(/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(env.CLASSY_DOMAIN), 'Use a bare DNS hostname for --domain.')
    check(env.BETTER_AUTH_URL === 'https://' + env.CLASSY_DOMAIN, 'Check BETTER_AUTH_URL against CLASSY_DOMAIN.')
  } else {
    check(env.BETTER_AUTH_URL === 'http://localhost:8787' && env.COLLAB_WS_URL === 'ws://localhost:8787', 'Use the local Worker origins on port 8787.')
  }
}

async function health(env) {
  for (const path of ['health', 'ready', 'navigation/auth-methods']) {
    const message = 'Check /api/' + path + ', service logs, origin and credentials.'
    const response = await fetch(env.BETTER_AUTH_URL + '/api/' + path, {
      redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: path === 'ready' ? { 'X-Readiness-Token': env.READINESS_TOKEN } : {},
    }).catch(() => null)
    check(response?.ok, message)
    const body = await response.json().catch(() => null)
    check(path === 'navigation/auth-methods' ? body?.github || body?.google || body?.email : body?.ok && body.service === 'app', message)
    console.log('/api/' + path + ' passed')
  }
}

async function main() {
  const args = parseArgs({ allowPositionals: true, options: {
    input: { type: 'string' }, domain: { type: 'string' }, 'dry-run': { type: 'boolean' }, health: { type: 'boolean' }, help: { type: 'boolean' },
  } })
  const { values: flags, positionals } = args
  if (flags.help) return console.log(usage)
  const docker = positionals[0] === 'docker'
  const worker = positionals[0] === 'worker'
  const action = positionals[1]
  check(docker || worker || positionals[0] === 'worker-local', usage)
  check(positionals.length === 1 || (worker && positionals.length === 2 && ['plan', 'provision', 'deploy'].includes(action)), usage)
  check(!action || !Object.keys(flags).length, usage)
  check(!flags.health || !(flags.input || flags.domain || flags['dry-run']), usage)
  check(docker || worker || !flags.domain, 'worker-local uses localhost:8787.')
  const name = docker ? 'ops/hetzner/.env' : worker ? 'ops/cloudflare/.env' : 'apps/worker/.dev.vars'
  const file = root + name
  const exists = existsSync(file)
  const original = exists ? privateFile(file) : ''
  const workerInput = [...auth.filter(key => !key.startsWith('SMTP_') && key !== 'ACME_EMAIL'), ...secrets, 'CLOUDFLARE_ACCOUNT_ID']
  const env = parse(original, worker ? [...workerInput, 'CLASSY_WORKER', 'CLASSY_DOMAIN', 'BETTER_AUTH_URL', 'COLLAB_WS_URL', 'CLASSY_D1_ID'] : undefined)
  if (action) check(exists, 'Configure the Worker first.')
  if (flags.health) {
    check(exists, 'Configure the target first.')
    if (worker) check(env.READINESS_TOKEN?.trim().length >= 32, 'Restore READINESS_TOKEN from backup.')
    validate(env, docker, worker)
    return health(env)
  }
  if (docker) {
    const version = command('docker', ['compose', 'version', '--short'], 'Install Docker Compose v2.24 or newer.')
    const [major, minor] = version.replace(/^v/, '').split('.').map(Number)
    check(major > 2 || (major === 2 && minor >= 24), 'Update Docker Compose to v2.24 or newer.')
    command('docker', ['info', '--format', '{{.ServerVersion}}'], 'Start Docker and check access to the daemon.')
  } else {
    command('pnpm', ['--version'], 'Install the pinned pnpm version.')
    check(existsSync(root + 'node_modules/.bin/wrangler'), 'Run pnpm install --frozen-lockfile first.')
  }
  const keys = docker ? [...secrets, 'COLLAB_INTERNAL_SECRET'] : secrets
  const changes = new Map()
  function put(key, value) {
    if (env[key]) check(env[key] === value, 'Existing ' + key + ' differs. Edit the private configuration explicitly.')
    else if (value) {
      env[key] = value
      changes.set(key, key + "='" + value + "'")
    }
  }
  if (flags.input) {
    for (const [key, value] of Object.entries(parse(privateFile(flags.input), worker ? workerInput : [...auth, ...keys]))) put(key, value)
  }
  if (docker || worker) {
    if (worker && !exists) put('CLASSY_WORKER', 'classy-' + randomBytes(6).toString('hex'))
    if (flags.domain) put('CLASSY_DOMAIN', flags.domain)
    check(env.CLASSY_DOMAIN, 'Supply --domain on first setup.')
    put('BETTER_AUTH_URL', 'https://' + env.CLASSY_DOMAIN)
    if (worker) put('COLLAB_WS_URL', 'wss://' + env.CLASSY_DOMAIN)
  } else {
    put('BETTER_AUTH_URL', 'http://localhost:8787')
    put('COLLAB_WS_URL', 'ws://localhost:8787')
  }
  validate(env, docker, worker)
  for (const key of keys) {
    if (worker && exists) check(env[key], 'Restore the missing ' + key + ' from backup.')
    if (!env[key]) put(key, randomBytes(32).toString('hex'))
    check(env[key].trim().length >= 32 && !/replace|example\.com/.test(env[key]), 'Check ' + key + ' (32 characters minimum).')
  }
  check(new Set(keys.map(key => env[key])).size === keys.length, 'Use a different secret for each setting.')
  if (action) {
    check(!changes.size, 'Restore the complete private Worker configuration.')
    const { runWorker } = await import('./cloudflare/worker.mjs')
    return runWorker(action, env, id => {
      check(privateFile(file) === original, 'Configuration changed. Retry.')
      writeFileSync(file, "\nCLASSY_D1_ID='" + id + "'\n", { flag: 'a' })
    })
  }
  let next = original
  for (const [key, line] of changes) {
    if (new RegExp('^' + key + '=', 'm').test(next)) next = next.replace(new RegExp('^' + key + '=.*$', 'm'), () => line)
    else next += (next && !next.endsWith('\n') ? '\n' : '') + line + '\n'
  }
  if (docker) command('bash', ['ops/hetzner/check-env.sh', '-'], 'Compose preflight failed. Check the storage and sign-in settings.', next)
  console.log(name, changes.size ? 'Set ' + [...changes.keys()].join(', ') : 'No changes')
  if (flags['dry-run'] || !changes.size) return
  const tmp = file + '.' + randomBytes(8).toString('hex') + '.local'
  writeFileSync(tmp, next, { flag: 'wx', mode: 0o600 })
  try {
    if (exists) {
      check(privateFile(file) === original, 'Configuration changed. Retry.')
      renameSync(tmp, file)
    } else linkSync(tmp, file)
  } finally { unlinkSync(tmp) }
  console.log(worker ? 'Private configuration saved. Run pnpm build and node ops/setup.mjs worker plan.' :
    'Private configuration saved. Start the service separately, then run with --health.')
}

main().catch(error => {
  console.error(error.code ? 'Check arguments, files and permissions. ' + usage : error.message)
  process.exitCode = 1
})
