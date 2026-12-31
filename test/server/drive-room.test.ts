import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { volume } from '../../apps/server/src/storage'
import { patchText, reconcile, replacementEdits } from '@classy/contracts/merge'
import { digest, Room } from '../../packages/server/src/drive/room'
import { DatabaseSync } from 'node:sqlite'

describe('drive publication', () => {
  it('refuses a partially transferred volume before creating databases or asset directories', () => {
    const root = mkdtempSync(join(tmpdir(), 'classy-incomplete-'))
    try {
      writeFileSync(join(root, '.importing'), 'Incomplete transfer')
      expect(() => volume(root).close()).toThrow(/incomplete/i)
      expect(readdirSync(root)).toEqual(['.importing'])
      rmSync(join(root, '.importing'))
      volume(root).close()
    } finally {
      rmSync(root, { recursive: true })
    }
  })

  it('hydrates the last checkpoint without overwriting a live edit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'classy-hydrate-'))
    const disk = volume(root)
    try {
      const room = disk.room('note', {
        read: async () => ({ path: 'Plan.md', text: 'live', durableText: 'saved', deleted: false }),
        write: async () => { throw new Error('Unexpected publication') },
      })
      expect(await room.hydration('device')).toMatchObject({ rev: 1, text: 'saved' })
      expect(await room.snapshot('editor')).toMatchObject({ rev: 2, text: 'live' })
      expect(await room.hydration('device')).toMatchObject({ rev: 1, text: 'saved' })
      expect(await room.snapshot('editor')).toMatchObject({ rev: 2, text: 'live' })
    } finally {
      disk.close()
      rmSync(root, { recursive: true })
    }
  })

  it('preserves compatible saves and rejects ambiguous replacements', () => {
    const base = 'Budget 10\r\n  \r\nFriday\r\n'
    expect(reconcile(base, base.replace('10', '20'), base.replace('Friday', 'Monday')))
      .toBe('Budget 20\r\n  \r\nMonday\r\n')
    expect(reconcile(base, base.replace('10', '20'), base.replace('10', '30'))).toBeNull()
    expect(reconcile('abc', 'aXbc', 'aYbc')).toBeNull()
  })

  it('keeps unchanged text identities between large edits and never splits a surrogate pair', () => {
    const doc = new Y.Doc()
    const text = doc.getText('content')
    const before = '😀 before\r\nanchored text\r\nafter 😀'
    text.insert(0, before)
    const anchor = Y.createRelativePositionFromTypeIndex(text, before.indexOf('anchored'))
    const next = '😁 ' + 'a'.repeat(1100) + '\r\nanchored text\r\n' + 'b'.repeat(1100) + ' 😄'
    patchText(text, next)
    expect(text.toString()).toBe(next)
    expect(Y.createAbsolutePositionFromRelativePosition(anchor, doc)?.index).toBe(next.indexOf('anchored'))
    expect(reconcile(before, before + ' peer', next)).toBeNull()
    const large = '🔥'.repeat(1300)
    expect(replacementEdits('left😀right', 'left' + large + 'right'))
      .toEqual([{ from: 4, to: 6, insert: large }])
    doc.destroy()
  })

  it('reopens evicted handles without losing a pending publication', async () => {
    const root = mkdtempSync(join(tmpdir(), 'classy-many-'))
    const disk = volume(root)
    try {
      const rooms = Array.from({ length: 45 }, (_, n) => disk.room('room-' + n))
      await Promise.all(rooms.map((room, n) => room.commit('editor', {
        action: 'create', path: 'Entry.md', op: 'first', text: String(n), base: 0,
      })))
      for (const [n, room] of rooms.entries()) {
        const checkpoint = join(root, 'bytes', await digest(String(n)))
        expect(readFileSync(checkpoint, 'utf8')).toBe(String(n))
        expect(await room.snapshot('editor')).toMatchObject({ rev: 1, text: String(n) })
      }
    } finally {
      disk.close()
      rmSync(root, { recursive: true })
    }
  }, 20_000)

  it('recovers an ambiguous upload without replaying it as a second edit', async () => {
    const db = new DatabaseSync(':memory:')
    let failed = false
    const blobs = new Map<string, string>()
    function start() {
      return new Room({
        sql: (query, ...args) => db.prepare(query).all(...args),
        transaction: fn => fn(),
        async put(hash, text) {
          blobs.set(hash, text)
          if (!failed) { failed = true; throw new Error('Lost acknowledgement') }
        },
      })
    }
    const create = { op: 'a', action: 'create', base: 0, text: 'original', path: 'a.md' } as const
    await expect(start().commit('a', create)).rejects.toMatchObject({ status: 503 })
    const room = start()
    expect(await room.commit('a', create)).toEqual({ rev: 1 })
    expect(blobs.size).toBe(1)
    await expect(room.commit('a', { ...create, text: 'other' })).rejects.toMatchObject({ status: 409 })
    db.close()
  })

  it('revalidates a pending device write after restart and retains the rejected bytes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'classy-pending-'))
    let disk = volume(root)
    let allowed = true
    const projection = {
      read: async () => ({ path: 'Plan.md', text: 'baseline', deleted: false }),
      async write() {
        if (allowed) throw new Error('interrupted')
        return 'conflict' as const
      },
    }
    const edit = { action: 'edit', op: 'write', base: 1, text: 'device draft' } as const
    try {
      const first = disk.room('note', projection)
      await expect(first.commit('device', edit)).rejects.toThrow('interrupted')
      disk.close()
      allowed = false
      disk = volume(root)
      const recovered = disk.room('note', projection)
      const receipt = await recovered.commit('device', edit)
      expect(receipt.conflict).toBeTruthy()
      expect(await recovered.snapshot('device')).toMatchObject({
        rev: 1, text: 'baseline', conflicts: [{ operation: edit }],
      })
      await expect(recovered.commit('other', {
        action: 'resolve', base: 1, op: 'resolve', text: 'other', conflict: receipt.conflict!,
      })).rejects.toMatchObject({ status: 403 })
    } finally {
      disk.close()
      rmSync(root, { recursive: true })
    }
  })

  it('excludes another volume owner and preserves anchors across compaction and restart', async () => {
    const root = mkdtempSync(join(tmpdir(), 'classy-test-'))
    let disk = volume(root)
    try {
      expect(() => volume(root)).toThrow()
      const room = disk.room('a')
      await room.commit('a', { op: 'a', action: 'create', base: 0, text: 'anchor', path: 'a.md' })
      const doc = new Y.Doc()
      Y.applyUpdate(doc, Buffer.from((await room.snapshot('a')).state, 'base64'))
      const anchor = Y.createRelativePositionFromTypeIndex(doc.getText('content'), 2)
      for (let i = 1; i <= 36; i++) {
        await room.commit('a', { op: String(i), action: 'edit', base: i, text: 'x'.repeat(i) + 'anchor' })
      }
      disk.close()
      disk = volume(root)
      const next = new Y.Doc()
      Y.applyUpdate(next, Buffer.from((await disk.room('a').snapshot('a')).state, 'base64'))
      expect(Y.createAbsolutePositionFromRelativePosition(anchor, next)?.index).toBe(38)
    } finally {
      disk.close()
      rmSync(root, { recursive: true })
    }
  })
})

it('keeps one revision for a recovered save that also changes its title', async () => {
  const root = mkdtempSync(join(tmpdir(), 'classy-title-'))
  let disk = volume(root)
  let current = { path: 'Before.md', text: '# Before', deleted: false }
  let writes = 0
  const edit = { action: 'edit', op: 'rename', base: 1, text: '# After' } as const
  const projection = {
    read: async () => current,
    async write() {
      if (++writes === 1) {
        current = { path: 'After.md', text: edit.text, deleted: false }
        throw new Error('Lost directory acknowledgement')
      }
      return { path: current.path }
    },
  }
  try {
    await expect(disk.room('note', projection).commit('device', edit)).rejects.toThrow('Lost directory acknowledgement')
    disk.close()
    disk = volume(root)
    const room = disk.room('note', projection)
    expect(await room.snapshot('device')).toMatchObject({ ...current, rev: 2 })
    expect(await room.commit('device', edit)).toEqual({ rev: 2 })
    expect(await room.history('device', 2)).toMatchObject(current)
    expect(writes).toBe(2)
  } finally {
    disk.close()
    rmSync(root, { recursive: true })
  }
})

it('retains divergent replacements, rename, deletion and restore across room restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'classy-history-'))
  let disk = volume(root)
  try {
    let room = disk.room('note')
    const text = '# Project\n\nMonday\n\nBudget 10\n'
    await room.commit('alice', { action: 'create', op: 'create', base: 0, path: 'Plan.md', text })
    for (const [actor, before, after] of [['alice', 'Project', 'Sprint'], ['bob', 'Monday', 'Tuesday'], ['disk', '10', '20']]) {
      await room.commit(actor, { action: 'edit', op: 'edit', base: 1, text: text.replace(before, after) })
    }
    const merged = '# Sprint\n\nTuesday\n\nBudget 20\n'
    const echo = { action: 'edit', op: 'echo', base: 4, text: merged } as const
    expect(await room.commit('alice', echo)).toEqual({ rev: 4 })
    expect(await room.commit('bob', echo)).toEqual({ rev: 4 })
    const conflict = await room.commit('bob', { action: 'edit', op: 'offline', base: 1, text: text.replace('10', '30') })
    expect(conflict.conflict).toBeTruthy()
    disk.close()
    disk = volume(root)
    room = disk.room('note')
    const snapshot = await room.snapshot('bob')
    expect(snapshot).toMatchObject({ rev: 4, text: merged, conflicts: [{ id: conflict.conflict, operation: { text: text.replace('10', '30') } }] })
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Buffer.from(snapshot.state, 'base64'))
    expect(doc.getText('content').toString()).toBe(merged)
    doc.destroy()
    await room.commit('bob', { action: 'resolve', op: 'resolve', base: 4, conflict: conflict.conflict!, text: merged })
    await room.commit('alice', { action: 'rename', op: 'rename', base: 4, path: 'Next.md' })
    expect(await room.snapshot('alice')).toMatchObject({ path: 'Next.md', rev: 5, conflicts: [] })
    await room.commit('alice', { action: 'delete', op: 'delete', base: 5 })
    expect((await room.commit('bob', { action: 'edit', op: 'late', base: 5, text: 'offline' })).conflict).toBeTruthy()
    await room.commit('alice', { action: 'restore', op: 'restore', base: 6, revision: 4 })
    expect(await room.snapshot('alice')).toMatchObject({ text: merged, path: 'Plan.md', deleted: false, rev: 7 })
  } finally {
    disk.close()
    rmSync(root, { recursive: true })
  }
})
