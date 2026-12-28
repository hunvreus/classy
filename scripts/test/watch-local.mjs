import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

// Use a separate package and API so the test never edits a running developer's source.
export async function verifyLocalWatch(cwd, port) {
  const write = (file, content) => writeFileSync(join(cwd, file), content)
  for (const dir of ['scripts/dev', 'packages/server/db/migrations', 'packages/contracts', 'node_modules/@classy']) {
    mkdirSync(join(cwd, dir), { recursive: true })
  }
  symlinkSync(join(cwd, 'packages/contracts'), join(cwd, 'node_modules/@classy/contracts'), 'dir')
  write('tsconfig.json', '{}')
  write('vite.config.mjs', 'export default { optimizeDeps: { noDiscovery: true } }')
  write('packages/contracts/package.json', JSON.stringify({
    type: 'module', name: '@classy/contracts', exports: { './*': './*.ts' },
  }))
  write('packages/contracts/value.ts', 'export const value = "first"')
  const contract = 'packages/contracts/shared.ts'
  const broken = 'export {value} from "./value"'
  write(contract, broken)
  write('scripts/dev/local.ts', `
    import {createServer} from 'node:http'
    import {value} from '@classy/contracts/shared'
    const server = createServer((req, res) => res.end(value))
    process.once('disconnect', () => server.close())
    server.listen(+process.argv[3], '127.0.0.1', () => process.send('ready'))
  `)

  const child = spawn(process.execPath, [resolve('scripts/dev/watch-local.mjs'), String(port)], { cwd })
  const exited = once(child, 'exit')
  let log = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk })
  const read = () => fetch('http://127.0.0.1:' + port + '/api/value', { signal: AbortSignal.timeout(2000) })
    .then(response => response.text()).catch(() => '')
  async function until(expectation) {
    for (let i = 0; i < 100 && child.exitCode === null; i++) {
      if (await expectation()) return
      await wait(75)
    }
    assert.fail('Local server did not reach expected state.\n' + log)
  }
  try {
    await until(() => log.includes('ERR_MODULE_NOT_FOUND'))
    assert.equal(await read(), 'Local API unavailable')
    write(contract, 'export {value} from "./value.ts"')
    await until(async () => await read() === 'first')
    log = ''
    write(contract, broken)
    await until(() => log.includes('ERR_MODULE_NOT_FOUND'))
    assert.equal(await read(), 'first', 'A broken import must leave the previous server running')
    write(contract, 'export const value = "recovered"')
    await until(async () => await read() === 'recovered')
    console.log('Local server retained the last good API and recovered on a shared contract save')
  } finally {
    child.kill('SIGINT')
    await exited
  }
}
