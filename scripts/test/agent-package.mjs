import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const destination = resolve(process.argv[2])
const manifest = JSON.parse(readFileSync('apps/cli/package.json', 'utf8'))
assert.equal(manifest.name, 'classy-cli')
assert.deepEqual(manifest.bin, { 'classy-agent': 'cli/classy-agent.mjs' })
assert.match(manifest.version, /^\d+\.\d+\.\d+$/)
if (process.argv[3] !== undefined) assert.equal(manifest.version, process.argv[3])

mkdirSync(destination, { recursive: true })
const [pack] = JSON.parse(execFileSync('npm', [
  'pack', './apps/cli', '--ignore-scripts', '--json', '--pack-destination', destination,
], { encoding: 'utf8' }))
assert.equal(pack.filename, `classy-cli-${manifest.version}.tgz`)
assert.deepEqual(pack.files.map(file => file.path).sort(), [
  'LICENSE',
  'README.md',
  'cli/classy-agent.mjs',
  'package.json',
  'skills/classy-agent/SKILL.md',
  'skills/classy-agent/agents/openai.yaml',
])

const prefix = mkdtempSync(join(tmpdir(), 'classy-cli-'))
try {
  execFileSync('npm', [
    'install', '--global', '--prefix', prefix, '--offline', '--ignore-scripts',
    '--no-audit', '--no-fund', join(destination, pack.filename),
  ], { cwd: prefix })
  const help = execFileSync(join(prefix, 'bin/classy-agent'), ['help'], { cwd: prefix, encoding: 'utf8' })
  assert.match(help, /Classy agent CLI/)
  assert.match(help, /classy-agent edit .* --base-token "\$REVIEWED_TOKEN"/)
  console.log(pack.filename, pack.integrity)
} finally {
  rmSync(prefix, { recursive: true, force: true })
}
