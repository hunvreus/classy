import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('deploy builds the default server and preserves prebuilt images', t => {
  const dir = mkdtempSync(join(tmpdir(), 'classy-deploy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const script of ['deploy.sh', 'deploy-lock.sh']) copyFileSync('ops/hetzner/' + script, join(dir, script))
  writeFileSync(dir + '/.env', '')
  for (const script of ['check-env.sh', 'status.sh']) writeFileSync(join(dir, script), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
  writeFileSync(dir + '/docker', `#!/bin/sh
echo "$*" >> commands
case "$*" in
  "compose config --images app") echo "$IMAGE" ;;
  "image inspect missing:1") exit 1 ;;
esac
`, { mode: 0o700 })
  function run(image, status) {
    writeFileSync(dir + '/commands', '')
    const result = spawnSync('bash', ['deploy.sh'], {
      cwd: dir, env: { PATH: dir + ':/usr/bin:/bin', IMAGE: image }, encoding: 'utf8',
    })
    assert.equal(result.status, status, result.stderr)
    return readFileSync(dir + '/commands', 'utf8')
  }
  assert.match(run('classy:local', 0), /compose build --pull app/)
  const hosted = run('classy:hosted', 0)
  assert.doesNotMatch(hosted, /compose build/)
  assert.match(hosted, /image inspect classy:hosted/)
  assert.match(hosted, /compose up .*--no-build/)
  assert.doesNotMatch(run('missing:1', 1), /compose (build|up)/)
})

test('private repeatable setup and dry runs', t => {
  const dir = mkdtempSync(join(tmpdir(), 'classy-setup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(dir + '/ops/hetzner', { recursive: true })
  for (const path of ['ops/setup.mjs', 'ops/hetzner/check-env.sh']) copyFileSync(path, join(dir, path))
  const secret = 'private-$value#with spaces'
  const file = dir + '/ops/hetzner/.env'
  const input = dir + '/input'
  const args = ['--domain', 'notes.classy.test', '--input', input]
  const write = value => writeFileSync(input, value, { mode: 0o600 })
  function run(status, ...flags) {
    const result = spawnSync(process.execPath, ['ops/setup.mjs', 'docker', ...flags], {
      cwd: dir, env: { PATH: dir + ':/usr/bin:/bin' }, encoding: 'utf8',
    })
    assert.ok(!(result.stdout + result.stderr).includes(secret))
    assert.equal(result.status, status, result.stderr)
    return result
  }
  writeFileSync(dir + '/docker', '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  assert.match(run(1, ...args).stderr, /Compose/)
  writeFileSync(dir + '/docker', '#!/bin/sh\necho 2.39.0\n')
  write('ACME_EMAIL=ops@classy.test\nGITHUB_CLIENT_ID=test\n')
  assert.match(run(1, ...args).stderr, /GITHUB_CLIENT_SECRET/)
  write(readFileSync(input, 'utf8') + "GITHUB_CLIENT_SECRET='" + secret + "'\n")
  run(1, ...args.slice(2), '--domain', 'http://invalid')
  run(0, ...args, '--dry-run')
  assert.deepEqual(readdirSync(dir + '/ops/hetzner'), ['check-env.sh'])
  run(0, ...args)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const original = readFileSync(file, 'utf8')
  assert.ok(original.includes(secret))
  writeFileSync(dir + '/directory.sqlite', 'keep')
  run(0, ...args)
  run(0)
  run(1, '--domain', 'other.classy.test')
  assert.equal(readFileSync(file, 'utf8'), original)
  assert.equal(readFileSync(dir + '/directory.sqlite', 'utf8'), 'keep')
})

test('Worker setup isolates secrets, resumes provisioning and pins deploys to the original D1', t => {
  const dir = mkdtempSync(join(tmpdir(), 'classy-worker-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const path of ['ops/cloudflare', 'apps/worker', 'node_modules/.bin']) mkdirSync(join(dir, path), { recursive: true })
  for (const path of ['ops/setup.mjs', 'ops/cloudflare/worker.mjs', 'apps/worker/wrangler.app.jsonc']) {
    copyFileSync(path, join(dir, path))
  }
  const account = 'a'.repeat(32)
  const secret = 'test-dollar-$HOME'
  const file = join(dir, 'ops/cloudflare/.env')
  const input = join(dir, 'input')
  const args = ['--domain', 'notes.classy.test', '--input', input]
  const calls = () => readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n')
  const run = (status, ...flags) => {
    const result = spawnSync(process.execPath, ['ops/setup.mjs', 'worker', ...flags], {
      cwd: dir, env: { PATH: process.env.PATH }, encoding: 'utf8',
    })
    assert.equal(result.status, status, result.stderr)
    assert.ok(!(result.stdout + result.stderr).includes(secret))
    assert.deepEqual(readdirSync(join(dir, 'apps/worker')), ['wrangler.app.jsonc'])
    return result
  }
  const settings = "CLOUDFLARE_ACCOUNT_ID=" + account + "\nGITHUB_CLIENT_ID=test\nGITHUB_CLIENT_SECRET='" + secret + "'\n"
  writeFileSync(input, settings + 'SMTP_HOST=invalid\n', { mode: 0o600 })
  writeFileSync(join(dir, 'node_modules/.bin/wrangler'), `#!/usr/bin/env node
const fs = require('node:fs')
const assert = require('node:assert/strict')
const args = process.argv.slice(2)
const config = JSON.parse(fs.readFileSync(args.at(-1)))
assert.equal(config.account_id, 'a'.repeat(32))
assert.equal(config.vars.COLLAB_WS_URL, 'wss://notes.classy.test')
assert.equal(config.routes[0].custom_domain, true)
assert.equal(config.workers_dev, false)
assert.ok(!JSON.stringify(config).includes('test-dollar'))
const db = config.d1_databases[0]
const call = args.slice(0, args.indexOf('--config')).join(' ')
fs.appendFileSync('calls', call + '\\n')
if (call === 'd1 list --json') console.log(JSON.stringify(fs.existsSync('db') ? [{ name: db.database_name, uuid: fs.readFileSync('db','utf8') }] : []))
if (call.startsWith('d1 create')) fs.writeFileSync('db','12345678-1234-1234-1234-123456789abc')
if (call.startsWith('r2 bucket create')) {
  if (!fs.existsSync('retry')) process.exit(1)
  fs.writeFileSync('bucket','')
}
if (call.startsWith('r2 bucket info') && !fs.existsSync('bucket')) process.exit(1)
if (call.startsWith('d1 migrations') && !fs.existsSync('migrate')) process.exit(1)
if (args.includes('--secrets-file')) {
  const path = args[args.indexOf('--secrets-file')+1]
  const secrets = JSON.parse(fs.readFileSync(path))
  assert.equal(fs.statSync(path).mode & 0o777, 0o600)
  assert.equal(secrets.GITHUB_CLIENT_SECRET, 'test-dollar-$HOME')
  assert.equal(secrets.CLOUDFLARE_ACCOUNT_ID, undefined)
  assert.equal(db.database_id, '12345678-1234-1234-1234-123456789abc')
}
`, { mode: 0o700 })
  run(1, ...args)
  writeFileSync(input, settings)
  run(0, ...args, '--dry-run')
  assert.deepEqual(readdirSync(join(dir, 'ops/cloudflare')), ['worker.mjs'])
  run(0, ...args)
  const original = readFileSync(file, 'utf8')
  run(0, 'plan')
  assert.equal(calls().length, 1)
  assert.match(calls()[0], /--dry-run/)
  run(1, 'deploy')
  run(1, 'provision')
  assert.equal(readFileSync(file, 'utf8'), original)
  writeFileSync(join(dir, 'retry'), '')
  run(0, 'provision')
  run(0, 'provision')
  assert.equal(calls().filter(line => line.startsWith('d1 create')).length, 1)
  assert.equal(calls().filter(line => line.startsWith('r2 bucket create')).length, 2)
  run(1, 'deploy')
  assert.ok(calls().at(-1).startsWith('d1 migrations apply DIRECTORY --remote --force'))
  writeFileSync(join(dir, 'migrate'), '')
  run(0, 'deploy')
  const upload = calls().at(-1)
  assert.match(upload, /--secrets-file/)
  assert.throws(() => statSync(upload.split('--secrets-file ')[1]), { code: 'ENOENT' })
  writeFileSync(join(dir, 'db'), '87654321-1234-1234-1234-123456789abc')
  run(1, 'deploy')
  assert.equal(calls().at(-1), 'd1 list --json')
})
