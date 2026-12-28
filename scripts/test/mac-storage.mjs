import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, mkdirSync, readFileSync, statSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const volume = process.argv[2]
const { blocks, bsize } = statfsSync(volume)
assert.notEqual(statSync(volume).dev, statSync(dirname(volume)).dev)
assert.ok(blocks * bsize <= 16 * 1024 ** 2)
const root = join(volume, 'replica')
mkdirSync(root)
const file = join(root, 'Test.md')
const head = { rev: 1, path: 'Test.md', text: 'Original', deleted: false }
const server = createServer((req, res) => {
  assert.equal(req.url, '/files/test/head')
  res.end(JSON.stringify(head))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const sync = () => promisify(execFile)('.output/Classy Editor.app/Contents/MacOS/classy-sync', [root], {
  env: { CLASSY_FILE_URL: 'http://127.0.0.1:' + server.address().port + '/files/test', CLASSY_TOKEN: 'test' },
})
try {
  await sync()
  assert.equal(readFileSync(file, 'utf8'), 'Original')
  head.rev++
  head.text = 'after permission recovery'
  chmodSync(root, 0o500)
  try {
    await assert.rejects(sync, /[Pp]ermission denied/)
    assert.equal(readFileSync(file, 'utf8'), 'Original')
  } finally {
    chmodSync(root, 0o700)
  }
  await sync()
  assert.equal(readFileSync(file, 'utf8'), head.text)
  const before = head.text
  head.rev++
  head.text = 'x'.repeat(120000)
  const filler = join(volume, 'filler')
  const { bavail } = statfsSync(volume)
  writeFileSync(filler, Buffer.alloc((bavail - 10) * bsize, 1))
  await assert.rejects(sync, /[Ff]ull|[Nn]o space left/)
  assert.equal(readFileSync(file, 'utf8'), before)
  unlinkSync(filler)
  await sync()
  assert.equal(readFileSync(file, 'utf8'), head.text)
  console.log('Filesystem permissions, full volume and recovery passed')
} finally {
  server.close()
}
