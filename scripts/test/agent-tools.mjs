import { verifyHostedMcp } from "./hosted-mcp.mjs"
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'

async function subscribe(base, headers) {
  const response = await fetch(base + '/events/stream', { headers, signal: AbortSignal.timeout(12_000) })
  assert.equal(response.status, 200)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending = ''
  async function read() {
    while (!pending.includes('\n\n')) {
      const { value, done } = await reader.read()
      assert.ok(!done, 'Agent stream closed unexpectedly')
      pending += value
    }
    const boundary = pending.indexOf('\n\n')
    const frame = pending.slice(0, boundary)
    pending = pending.slice(boundary + 2)
    return frame
  }
  assert.equal(await read(), ': connected')
  return {
    close: () => reader.cancel(),
    async next(type) {
      for (;;) {
        const frame = await read()
        if (frame.startsWith(':')) continue
        const data = JSON.parse(frame.split('data: ')[1])
        assert.equal(data.type, type)
        return data.id
      }
    },
  }
}

async function verifyEvents({ origin, note, agent, edit }) {
  const base = origin + '/api/agent/notes/' + note
  const headers = { authorization: 'Bearer ' + agent.token, 'Content-Type': 'application/json' }
  async function api(path, body) {
    const result = await fetch(base + path, { headers, method: body ? 'POST' : 'GET', body: JSON.stringify(body) })
    assert.equal(result.status, 200, path)
    return result.json()
  }
  const stream = await subscribe(base, headers)
  try {
    await api('/presence', { status: 'reading' })
    const cursor = await stream.next('presence.changed')
    const state = await api('/state')
    assert.ok(state.presence.some(row => row.agentId === agent.agent.id && row.status === 'reading'))
    const result = await edit()
    const next = await stream.next('text.settled')
    const batch = await api('/events/pending?after=' + cursor)
    assert.equal(batch.events[0].id, next)
    await api('/events/ack', { upToId: next })
    const replay = await subscribe(base, { ...headers, 'Last-Event-ID': cursor })
    try {
      assert.equal(await replay.next('text.settled'), next)
    } finally {
      await replay.close()
    }
    return result
  } finally {
    await stream.close()
  }
}

export async function verifyAgentTools({ origin, workspace, a, req }) {
  for (const headers of [{cookie:a}, {cookie:a,origin:'https://other.test'}]) {
    const response=await fetch(origin+'/api/user/agents',{method:'POST',headers})
    assert.equal(response.status,403)
  }
  await verifyHostedMcp({origin, workspace, a, req})
  const agent = await req(a, 'user/agents', { name: 'MCP test', expiresInDays: 1, access: 'edit', selectedWorkspaces: null }, 'POST', 201)
  const mcp = spawn(process.execPath, ['--import', 'tsx', 'packages/agent/src/mcp.ts'], {
    env: {
      ...process.env,
      CLASSY_AGENT_BASE_URL: origin,
      CLASSY_AGENT_TOKEN: agent.token,
      CLASSY_AGENT_WORKSPACE_ID: workspace,
    },
    stdio: ['pipe', 'pipe', 'inherit'],
    timeout: 30000,
  })
  const closed = once(mcp, 'close')
  const output = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]()
  let sequence = 0
  async function request(method, params) {
    const id = ++sequence
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    const line = await output.next()
    assert.ok(!line.done, 'MCP process exited')
    const response = JSON.parse(line.value)
    assert.equal(response.id, id)
    assert.equal(response.error, undefined)
    return response.result
  }
  async function tool(name, args = {}, failure = false) {
    const result = await request('tools/call', { name: 'classy_' + name, arguments: args })
    const text = result.content[0].text
    assert.equal(Boolean(result.isError), failure, text)
    return failure ? text : JSON.parse(text)
  }
  try {
    await request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'Classy test', version: '1' },
    })
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    assert.equal((await request('tools/list', {})).tools.length, 7)
    assert.equal((await tool('me')).agent.id, agent.agent.id)
    const note = (await tool('create', { content: '# Sketch\n\nReview draft' })).note.id
    assert.ok((await tool('list')).resources.some((r) => r.id === note))
    assert.ok((await tool('search', { query: 'Sketch' })).results.some((r) => r.id === note))
    const original = await tool('read', { note })
    const change = { note, baseToken: original.mutationBase.token, oldText: 'draft', newText: 'final' }
    const updated = await verifyEvents({ origin, note, agent, edit: () => tool('replace', change) })
    assert.equal(updated.snapshot.markdown, '# Sketch\n\nReview final')
    assert.match(await tool('replace', change, true), /Conflict.*stale_base/)
    const missing = { ...change, baseToken: updated.snapshot.mutationBase.token }
    assert.match(await tool('replace', missing, true), /HTTP 404.*anchor_not_found.*Anchor not found/)
    await tool('comment', {
      note,
      baseToken: updated.snapshot.mutationBase.token,
      quote: 'final',
      text: 'Confirmed',
    })
    await req(a, 'user/agents', { agentId: agent.agent.id }, 'DELETE')
    assert.match(await tool('read', { note }, true), /401/)
    console.log('MCP tools and SDK passed, including stale edits and revocation')
  } finally {
    mcp.stdin.end()
    await closed
  }
}
