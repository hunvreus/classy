import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export function runWorker(action, env, saveDatabase) {
  if (!['plan', 'provision', 'deploy'].includes(action)) throw new Error('Unknown Worker action.')
  const {
    CLASSY_WORKER: name, CLASSY_DOMAIN: domain, CLOUDFLARE_ACCOUNT_ID: account,
    CLASSY_D1_ID: id, BETTER_AUTH_URL, COLLAB_WS_URL, ...secrets
  } = env
  if (id && !uuid.test(id)) throw new Error('Check CLASSY_D1_ID.')
  if (action === 'deploy' && !id) throw new Error('Run worker provision before deploying.')
  if (process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_ACCOUNT_ID !== account) {
    throw new Error('CLOUDFLARE_ACCOUNT_ID differs from the saved account.')
  }

  const config = JSON.parse(readFileSync(join(root, 'apps/worker/wrangler.app.jsonc'), 'utf8'))
  const database = name + '-directory'
  const bucket = name + '-bytes'
  Object.assign(config, {
    name, account_id: account, workers_dev: false, preview_urls: false,
    routes: [{ pattern: domain, custom_domain: true }],
    vars: { BETTER_AUTH_URL, COLLAB_WS_URL },
  })
  Object.assign(config.d1_databases[0], { database_name: database, database_id: id })
  config.r2_buckets[0].bucket_name = bucket
  console.log('Worker', name, 'on', domain, 'with D1', database, 'and R2', bucket)
  const temp = mkdtempSync(join(tmpdir(), 'classy-worker-'))
  // Keep Wrangler's source, asset and migration paths relative to apps/worker.
  const path = join(root, 'apps/worker', name + '-' + temp.slice(-6) + '.json')
  const secretPath = join(temp, 'secrets.json')
  const childEnv = { ...process.env, CLOUDFLARE_ACCOUNT_ID: account, WRANGLER_SEND_METRICS: 'false', WRANGLER_LOAD_DOT_ENV: 'false' }
  function wrangler(args, capture = false) {
    const result = spawnSync(join(root, 'node_modules/.bin/wrangler'), [...args, '--config', path], {
      cwd: root, env: childEnv, encoding: 'utf8', stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
    })
    if (result.status !== 0) throw new Error('Wrangler failed during ' + args[0] + '. Check the target and retry.')
    return result.stdout
  }
  function findDatabase() {
    const rows = JSON.parse(wrangler(['d1', 'list', '--json'], true))
    return rows.find(row => row.name === database)?.uuid
  }
  function bundle(dry) {
    wrangler(['deploy', '--no-autoconfig', '--tsconfig', join(root, 'tsconfig.worker.json'),
      ...(dry ? ['--dry-run'] : ['--secrets-file', secretPath])])
  }
  let created = false
  try {
    writeFileSync(path, JSON.stringify(config), { mode: 0o600, flag: 'wx' })
    created = true
    if (action === 'plan') return bundle(true)
    let actual = findDatabase()
    if (!id && action === 'provision') {
      const resuming = Boolean(actual)
      if (!actual) {
        wrangler(['d1', 'create', database, '--no-update-config'])
        actual = findDatabase()
      }
      if (!uuid.test(actual ?? '')) throw new Error('Could not resolve the new D1 database.')
      // Retry a partially completed first install without creating another bucket.
      if (resuming) {
        let exists = false
        try {
          wrangler(['r2', 'bucket', 'info', bucket])
          exists = true
        } catch {
          console.log('Could not verify the bucket. Attempting creation under the original name.')
        }
        if (exists) return saveDatabase(actual)
      }
      wrangler(['r2', 'bucket', 'create', bucket, '--no-update-config'])
      saveDatabase(actual)
      return
    }
    if (!id || actual !== id) throw new Error('D1 binding changed. Check the account and saved database ID.')
    wrangler(['r2', 'bucket', 'info', bucket])
    if (action === 'provision') return
    bundle(true)
    writeFileSync(secretPath, JSON.stringify(secrets), { mode: 0o600, flag: 'wx' })
    wrangler(['d1', 'migrations', 'apply', 'DIRECTORY', '--remote', '--force'])
    bundle(false)
  } finally {
    if (created) rmSync(path, { force: true })
    rmSync(temp, { recursive: true, force: true })
  }
}
