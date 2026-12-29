import { DatabaseSync } from 'node:sqlite'
import { lstatSync, mkdirSync } from 'node:fs'
import { open, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { Room, type Projection, type Storage } from '@/server/drive/room'

export function volume(root: string) {
  if (lstatSync(join(root, '.importing'), { throwIfNoEntry: false })) {
    throw new Error('Incomplete volume transfer. Finish or repeat the transfer before starting Classy.')
  }
  mkdirSync(join(root, 'bytes'), { recursive: true, mode: 0o700 })
  const owner = new DatabaseSync(join(root, 'owner.sqlite'))
  try { owner.exec('BEGIN EXCLUSIVE') } catch (error) {
    owner.close()
    throw error
  }
  const rooms = new Map<string, Room>()
  const handles = new Map<string, DatabaseSync>()
  let closed = false

  // Statements and transactions are synchronous. A long-lived room can safely
  // reopen its handle between statements, including after an awaited object put.
  function database(file: string) {
    if (closed) throw new Error('Volume closed')
    const active = handles.get(file)
    if (active) {
      handles.delete(file)
      handles.set(file, active)
      return active
    }
    if (handles.size >= 32) {
      const oldest = handles.keys().next().value!
      handles.get(oldest)!.close()
      handles.delete(oldest)
    }
    const db = new DatabaseSync(join(root, file + '.room.sqlite'))
    db.exec('PRAGMA journal_mode=WAL')
    handles.set(file, db)
    return db
  }
  return {
    close() {
      closed = true
      for (const db of handles.values()) db.close()
      handles.clear()
      rooms.clear()
      owner.close()
    },
    room(file: string, projection?: Projection) {
      const current = rooms.get(file)
      if (current) return current
      const storage: Storage = {
        sql: (query, ...args) => database(file).prepare(query).all(...args),
        transaction(fn) {
          const db = database(file)
          db.exec('BEGIN IMMEDIATE')
          try {
            const result = fn()
            db.exec('COMMIT')
            return result
          } catch (error) {
            db.exec('ROLLBACK')
            throw error
          }
        },
        async put(hash, text) {
          const path = join(root, 'bytes', hash)
          const temp = path + '.' + crypto.randomUUID()
          const handle = await open(temp, 'wx', 0o600)
          try {
            try {
              await handle.writeFile(text)
              await handle.sync()
            } finally { await handle.close() }
            await rename(temp, path)
          } catch (error) {
            await unlink(temp).catch(() => {})
            throw error
          }
          // Windows cannot flush a read-only directory handle. The file was synced before rename.
          if (process.platform === 'win32') return
          const directory = await open(join(root, 'bytes'), 'r')
          try { await directory.sync() } finally { await directory.close() }
        },
      }
      const room = new Room(storage, projection)
      rooms.set(file, room)
      return room
    },
  }
}
