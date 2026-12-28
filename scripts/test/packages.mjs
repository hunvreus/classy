import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { arch, type } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

// Run from outside the checkout so a missing bundled helper can't fall back to target/release.
export async function verifyPackages({ origin, workspace, a, req, root }) {
  const { name, version } = JSON.parse(readFileSync('apps/cli/package.json', 'utf8'))
  const platform = type() + '-' + (arch() === 'x64' ? 'x86_64' : arch())
  const archive = resolve('.output', 'classy-cli-' + platform + '.tar.gz')
  const env = { PATH: process.env.PATH, HOME: root }
  const options = { cwd: root, env, timeout: 30000 }
  await run('tar', ['-xzf', archive], options)
  await run('npm', [
    'install', '--prefix', root, '--offline', '--no-audit', '--no-fund', '--ignore-scripts',
    resolve('.output', name + '-' + version + '.tgz'),
  ], options)
  const key = await req(a, 'user/agents', {
    name: 'Package check', expiresInDays: 1, access: 'view', selectedWorkspaces: [workspace],
  }, 'POST', 201)
  const agent = (command) => run(join(root, 'node_modules/.bin/classy-agent'), [command], {
    ...options, env: { ...env, CLASSY_AGENT_BASE_URL: origin, CLASSY_AGENT_TOKEN: key.token },
  })
  assert.equal(JSON.parse((await agent('me')).stdout).agent.id, key.agent.id)

  const parent = (await req(a, 'workspaces/' + workspace + '/folders', {}, 'POST', 201)).id
  const device = await req(a, 'sync/trees/' + workspace + '/devices', {
    name: 'Package check', folder: parent,
  }, 'POST', 201)
  const folder = join(root, 'sync')
  mkdirSync(folder)
  const sync = (...args) => run(join(root, 'classy-cli/classy'), ['sync', folder, ...args], {
    ...options, env: { ...env, CLASSY_URL: origin, CLASSY_SYNC_TOKEN: device.token },
  })
  await sync()
  const image = readFileSync('public/assets/email-logo.png')
  writeFileSync(join(folder, 'Photo.png'), image)
  const note = join(folder, 'Example.md')
  writeFileSync(note, '# Example\n\n![[Photo.png]]')
  await sync()
  const url = origin + '/api/sync/tree'
  const headers = { authorization: 'Bearer ' + device.token }
  const snapshot = async () => (await fetch(url, { headers })).json()
  const before = await snapshot()
  const photo = before.media.find(item => item.name === 'Photo.png')
  assert.ok(photo)
  const response = await fetch(url + '/media/' + photo.id, { headers })
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), image)
  assert.equal(before.files.length, 0)
  await sync('--publish', note)
  const published = await snapshot()
  assert.equal(published.files.length, 1)
  const { resources } = JSON.parse((await agent('resources')).stdout)
  assert.ok(resources.some(item => item.id === published.files[0].id))
  console.log('Packaged Drive and agent CLIs passed attachment upload, explicit note publishing and discovery')
}
