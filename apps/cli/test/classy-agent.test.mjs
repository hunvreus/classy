import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const cliPath = new URL('../cli/classy-agent.mjs', import.meta.url)

test('prints command help', async () => {
  const { stdout } = await execFileAsync(process.execPath, [cliPath.pathname, 'help'])

  assert.match(stdout, /Classy agent CLI/)
  assert.match(stdout, /replace-block/)
  assert.match(stdout, /CLASSY_AGENT_TOKEN/)
})

test('runs through an installed bin symlink', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'classy-agent-test-'))
  const binPath = join(dir, 'classy-agent')
  await symlink(cliPath.pathname, binPath)

  const { stdout } = await execFileAsync(binPath, ['help'])

  assert.match(stdout, /Classy agent CLI/)
})

test('fails before network requests when the token is missing', async () => {
  await assert.rejects(
    execFileAsync(process.execPath, [cliPath.pathname, 'me'], {
      env: { ...process.env, CLASSY_AGENT_TOKEN: '' },
    }),
    { stderr: /Missing CLASSY_AGENT_TOKEN or --token/ },
  )
})

test('validates edit operation JSON locally', async () => {
  await assert.rejects(
    execFileAsync(process.execPath, [cliPath.pathname, 'edit', 'note_1', 'not-json'], {
      env: { ...process.env, CLASSY_AGENT_TOKEN: 'clsy_agt_test' },
    }),
    { stderr: /Invalid operations-json/ },
  )
})

test('keeps explicit document ids after --all and supports literal positional values', async () => {
  const { parseArgs } = await import(cliPath)
  const env = { CLASSY_AGENT_NOTE_ID: 'fallback' }
  const edit = parseArgs(['find-replace-doc', '--all', 'selected', 'from', 'to'], env)
  assert.equal(edit.config.noteId, 'selected')
  assert.equal(edit.operations[0].occurrence, 'all')
  assert.equal(parseArgs(['find-replace-doc', '--', '---', 'two'], env).operations[0].oldText, '---')
  assert.throws(() => parseArgs(['find-replace-doc', '--al', 'selected', 'from', 'to'], env), /Unknown/)
})

test('accepts empty Markdown and frontmatter without treating it as a flag', async () => {
  const { parseArgs } = await import(cliPath)
  for (const text of ['', '---\ntitle: A\n---\nBody', '--literal']) {
    const edit = parseArgs(['replace-block', 'note', 'ref', '--text', text], {})
    assert.equal(edit.operations[0].block.markdown, text)
  }
  assert.throws(() => parseArgs(['replace-block', 'note', 'ref', '--text', '', '--file', 'anything'], {}), /not both/)
})

test('uses the reviewed base token and reports the API conflict code and message', async t => {
  const { run } = await import(cliPath)
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options })
    if (url.endsWith('/snapshot')) return Response.json({ mutationBase: { token: 'unreviewed' } })
    return Response.json({ code: 'stale_base', error: 'Document changed' }, { status: 409 })
  })
  await assert.rejects(run(['find-replace-doc', 'note', 'old', 'new', '--base-token', 'reviewed'], {
    CLASSY_AGENT_TOKEN: 'test',
  }), /409.*stale_base.*Document changed/)
  assert.equal(requests.length, 1)
  assert.equal(JSON.parse(requests[0].options.body).baseToken, 'reviewed')
})
