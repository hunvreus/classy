import { toTextReplacement } from '@classy/contracts/merge'
import * as Y from 'yjs'
import { flushRoomState, loadOrCreateDocState } from '@/server/collab/state'
import type { VersionActorInput } from '@/server/workspace/history'
import { versionEdit, type VersionEditInput } from '@/server/workspace/version-attribution'

type Change = { actor: VersionActorInput, edit: VersionEditInput }

// A log belongs to one room. The room serializes every read, edit and flush.
// Row zero is the base for replaying pending updates, never an idle read cache.
export class DocumentLog {
  private doc?: Y.Doc
  private readonly sql

  constructor(private readonly storage: DurableObjectStorage) {
    this.sql = storage.sql
    this.sql.exec('create table if not exists live (id integer primary key, file text, bytes blob, change text)')
  }

  pending() {
    return this.sql.exec('select 1 from live where id > 0 limit 1').toArray().length > 0
  }

  async load(file: string) {
    if (this.doc) return this.doc
    const doc = new Y.Doc()
    if (this.pending()) {
      for (const row of this.sql.exec('select bytes from live order by id').toArray()) {
        Y.applyUpdate(doc, new Uint8Array(row.bytes as ArrayBuffer))
      }
    } else {
      const state = await loadOrCreateDocState(file)
      Y.applyUpdate(doc, state)
      this.sql.exec('insert or replace into live values (0,?,?,null)', file, state)
    }
    return this.doc = doc
  }

  release() {
    if (!this.doc) return
    this.doc.destroy()
    this.doc = undefined
    if (!this.pending()) this.sql.exec('delete from live')
  }

  async append(file: string, actor: VersionActorInput, doc: Y.Doc, apply: () => void, schedule: () => Promise<void>) {
    const before = doc.getText('content').toString()
    const updates: Uint8Array[] = []
    const capture = (data: Uint8Array) => updates.push(data)
    doc.on('update', capture)
    try {
      apply()
      if (!updates.length) return
      const bytes = Y.mergeUpdates(updates)
      const change = toTextReplacement(before, doc.getText('content').toString())
      const edit = versionEdit(actor, change, 0, actor.lastSeenAt)
      await schedule()
      this.sql.exec('insert into live(file,bytes,change) values (?,?,?)', file, bytes, JSON.stringify({ actor, edit }))
      return bytes
    } catch (error) {
      // Rebuild from durable rows before accepting another edit.
      this.release()
      throw error
    } finally {
      doc.off('update', capture)
    }
  }

  async checkpoint(deferRewrite: (rewrite: () => Promise<void>) => void) {
    const rows = this.sql.exec('select id,file,change from live where id > 0 order by id').toArray()
    if (!rows.length) return true
    const file = String(rows[0].file)
    const doc = await this.load(file)
    const changes = rows.map(row => {
      const change = JSON.parse(String(row.change)) as Change
      change.edit.sequence = Number(row.id)
      return change
    })
    const result = await flushRoomState(file, doc, changes.map(c => c.actor), changes.map(c => c.edit), { deferRewrite })
    if (result.rejected) {
      // Only an explicit rejection discards uncommitted edits.
      this.sql.exec('delete from live')
      this.release()
      return false
    }
    this.storage.transactionSync(() => {
      this.sql.exec('delete from live')
      this.sql.exec('insert into live values(0,?,?,null)', file, Y.encodeStateAsUpdate(doc))
    })
    return true
  }
}
