import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocket } from 'ws'

// A second socket observing an update proves that it reached the room
// before the lock/trash request, independently of the autosave interval.
export async function verifyCheckpoints({ cookie, guest, workspace, req, connect, disconnect, until, worker }) {
  const root = 'workspaces/' + workspace
  // On Node a browser can clear its draft as soon as the sync head matches.
  // Check the saved Markdown while both sockets are still open.
  if (!worker) {
    const id = (await req(cookie, root + '/notes', {}, 'POST', 201)).id
    const session = 'collab/' + id + '/session'
    const first = await connect(cookie, session)
    const second = await connect(cookie, session)
    first.text.insert(0, 'Before autosave')
    await until(() => second.text.toString() === 'Before autosave')
    const head = await req(cookie, 'sync/files/' + id + '/head')
    assert.equal(head.text, 'Before autosave')
    assert.equal((await req(cookie, root + '/notes/' + id)).content, head.text)
    assert.equal(head.path, 'Before autosave.md')
    assert.equal((await req(cookie, 'sync/files/' + id + '/head')).rev, head.rev)
    disconnect()
  }
  const results = {}
  for (const action of ['lock', 'trash', 'trashFolder']) {
    const parentFolderId = action === 'trashFolder'
      ? (await req(cookie, root + '/folders', {}, 'POST', 201)).id
      : null
    const id = (await req(cookie, root + '/notes', { parentFolderId }, 'POST', 201)).id
    const path = root + '/notes/' + id
    const session = 'collab/' + id + '/session'
    const first = await connect(cookie, session)
    const second = await connect(cookie, session)
    first.text.insert(0, action)
    await until(() => second.text.toString() === action)
    if (parentFolderId) {
      const folder = root + '/folders/' + parentFolderId
      await req(cookie, folder, { trashed: true }, 'PATCH', 204)
      disconnect()
      await req(cookie, folder, { trashed: false }, 'PATCH')
    } else {
      const property = action === 'lock' ? 'locked' : 'trashed'
      await req(cookie, path, { [property]: true }, 'PATCH')
      disconnect()
      await req(cookie, path, { [property]: false }, 'PATCH')
    }
    results[action] = (await req(cookie, path)).content
  }
  assert.deepEqual(results, { lock: 'lock', trash: 'trash', trashFolder: 'trashFolder' })
  const id = (await req(cookie, root + '/notes', {}, 'POST', 201)).id
  const path = root + '/notes/' + id
  const session = 'collab/' + id + '/session'
  const { user } = await req(guest, 'navigation/session')
  await req(cookie, path + '/shares', { email: user.email, accessLevel: 'edit' }, 'PUT')
  const owner = await connect(cookie, session)
  const other = await connect(guest, session)
  other.text.insert(0, 'Accepted before revocation')
  await until(() => owner.text.toString() === 'Accepted before revocation')
  await req(cookie, path + '/shares', { granteeId: user.id }, 'DELETE')
  await until(() => !other.provider.wsconnected)
  await until(async () => (await req(cookie, path)).content === 'Accepted before revocation')
  assert.ok(owner.provider.wsconnected)
  disconnect()
  await req(guest, session, undefined, 'GET', 404)
  const reopened = await connect(cookie, session)
  assert.equal(reopened.text.toString(), 'Accepted before revocation')
  disconnect()
  console.log('Live edits survived lock, trash, folder trash and permission revocation')
}

export async function verifyDriveAccess({ origin, workspace, req, owner, login }) {
  const email = 'watch@classy.test'
  const member = await login(email)
  const id = (await req(member, 'navigation/session')).user.id
  const root = 'workspaces/' + workspace
  await req(owner, root + '/invites', { email, role: 'member' }, 'POST', 201)
  const device = await req(member, 'sync/trees/' + workspace + '/devices', { name: 'Test watch' }, 'POST', 201)
  const toggle = localSync => req(owner, root + '/settings', { config: { localSync } }, 'PATCH')
  async function check(revoke, query = '') {
    const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/api/sync/watch' + query, {
      // Wrangler may hold TCP open after the WebSocket close frame.
      closeTimeout: 1000,
      headers: { authorization: 'Bearer ' + device.token },
    })
    try {
      await once(socket, 'message', { signal: AbortSignal.timeout(5000) })
      const [[code]] = await Promise.all([
        once(socket, 'close', { signal: AbortSignal.timeout(5000) }),
        revoke(),
      ])
      assert.equal(code, 1008)
    } finally {
      socket.close()
    }
  }
  await check(() => toggle(false), '?reconnect=1')
  await toggle(true)
  await check(() => req(owner, root + '/members/' + id + '/remove', {}))
  console.log('Drive watches closed after sync policy change and member removal')
}
