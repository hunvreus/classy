import * as Y from 'yjs'
import { driveTextLimit, type Conflict, type Operation, type Receipt, type Revision, type Snapshot } from '@classy/contracts/drive'
import { patchText, reconcile } from '@classy/contracts/merge'

export interface Storage {
  sql(query: string, ...args: (string | number)[]): Record<string, unknown>[]
  transaction<T>(fn: () => T): T
  put(hash: string, text: string): Promise<void>
}

export interface Projection {
  read(actor: string): Promise<{ path: string, text: string, deleted: boolean, durableText?: string }>
  write(actor: string, before: Revision, next: Revision): Promise<{ path: string } | 'conflict'>
}

export class DriveError extends Error {
  constructor(readonly status: 403 | 404 | 409 | 413 | 503, message: string) { super(message) }
}

type Pending = {
  actor: string, input: string, op: string, base: number, result: Receipt,
  operation?: Operation, revision?: Revision, update?: string, conflict?: Conflict, resolved?: string
}

function encode(data: Uint8Array) {
  let binary = ''
  for (let offset = 0; offset < data.length; offset += 8192) {
    binary += String.fromCharCode(...data.subarray(offset, offset + 8192))
  }
  return btoa(binary)
}

function apply(doc: Y.Doc, update: string) {
  Y.applyUpdate(doc, Uint8Array.from(atob(update), char => char.charCodeAt(0)))
}

export async function digest(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

export class Room {
  private tail: Promise<void> = Promise.resolve()
  private readonly sql: Storage['sql']

  constructor(private readonly storage: Storage, private readonly projection?: Projection) {
    this.sql = storage.sql.bind(storage)
    for (const schema of [
      'revisions (rev INTEGER PRIMARY KEY, data TEXT NOT NULL, hash TEXT NOT NULL)',
      'updates (rev INTEGER PRIMARY KEY, data TEXT NOT NULL)',
      'receipts (actor TEXT, op TEXT, input TEXT, data TEXT, PRIMARY KEY(actor,op))',
      'conflicts (id TEXT PRIMARY KEY, data TEXT NOT NULL, resolved INTEGER)',
      'pending (slot INTEGER PRIMARY KEY, data TEXT NOT NULL)',
    ]) this.sql('CREATE TABLE IF NOT EXISTS ' + schema)
  }

  private read<T>(query: string, ...args: (number | string)[]): T | undefined {
    const row = this.sql(query, ...args)[0]
    return row && JSON.parse(String(row.data))
  }

  private head() {
    return this.read<Revision>('SELECT data FROM revisions ORDER BY rev DESC LIMIT 1')
  }

  private revision(rev: number) {
    const row = this.read<Revision>('SELECT data FROM revisions WHERE rev=?', rev)
    if (!row) throw new DriveError(409, 'Unknown revision')
    return row
  }

  private document() {
    const doc = new Y.Doc()
    for (const row of this.sql('SELECT data FROM updates ORDER BY rev')) apply(doc, String(row.data))
    return doc
  }

  private run<T>(actor: string, action: (durableText?: string) => T | Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      await this.publish()
      if (!this.projection) return action()
      const { durableText, ...current } = await this.projection.read(actor)
      // A first hydration may happen between a live edit and its checkpoint.
      // Preserve a real merge base without ever rolling a live head back.
      if (durableText !== undefined && !this.head()) await this.capture({ ...current, text: durableText })
      await this.capture(current)
      return action(durableText)
    })
    this.tail = result.then(() => {}, () => {})
    return result
  }

  // Snapshot edits made by other Classy writers before comparing a replica base.
  private async capture(value: Awaited<ReturnType<Projection['read']>>) {
    const head = this.head()
    if (head && head.path === value.path && head.text === value.text && head.deleted === value.deleted) return
    const base = head?.rev ?? 0
    const op = crypto.randomUUID()
    const revision = { ...value, rev: base + 1, op, actor: 'workspace' }
    await this.stage({ actor: revision.actor, op, base, input: '', result: { rev: revision.rev } }, revision)
  }

  hydration(actor: string): Promise<Revision> {
    return this.run(actor, async durableText => {
      const head = this.head()
      if (!head) throw new DriveError(404, 'Missing file')
      if (durableText === undefined || head.text === durableText) return head
      const base = this.read<Revision>('SELECT data FROM revisions WHERE hash=? ORDER BY rev DESC LIMIT 1', await digest(durableText))
      if (!base || base.deleted || base.text !== durableText) throw new DriveError(503, 'Waiting for document checkpoint')
      return base
    })
  }

  snapshot(actor: string): Promise<Snapshot> {
    return this.run(actor, () => {
      const head = this.head()
      if (!head) throw new DriveError(404, 'Missing file')
      const conflicts = this.sql('SELECT data FROM conflicts WHERE resolved IS NULL ORDER BY rowid')
        .map(row => JSON.parse(String(row.data)) as Conflict)
      return { ...head, conflicts, state: encode(Y.encodeStateAsUpdate(this.document())) }
    })
  }

  history(actor: string, rev: number) {
    return this.run(actor, () => this.revision(rev))
  }

  commit(actor: string, op: Operation): Promise<Receipt> {
    return this.run(actor, async () => {
      const input = await digest(JSON.stringify(op))
      const prior = this.sql('SELECT input,data FROM receipts WHERE actor=? AND op=?', actor, op.op)[0]
      if (prior) {
        if (prior.input !== input) throw new DriveError(409, 'Operation ID reused')
        return JSON.parse(String(prior.data)) as Receipt
      }
      const head = this.head()
      const base = head?.rev ?? 0
      const pending: Pending = { actor, input, op: op.op, base, result: { rev: base } }
      const next = this.plan(pending, head, op)
      if (next && this.projection) pending.operation = op
      await this.stage(pending, next)
      return this.read<Receipt>('SELECT data FROM receipts WHERE actor=? AND op=?', actor, op.op)!
    })
  }

  private async stage(pending: Pending, next?: Revision) {
    if (next) {
      if (next.text.length > driveTextLimit) throw new DriveError(413, 'Document too large')
      const doc = this.document()
      const vector = Y.encodeStateVector(doc)
      patchText(doc.getText('content'), next.text)
      pending.revision = next
      pending.result.rev = next.rev
      pending.update = encode(Y.encodeStateAsUpdate(doc, vector))
      doc.destroy()
    }
    this.sql('INSERT INTO pending VALUES (1,?)', JSON.stringify(pending))
    await this.publish()
  }

  private plan(pending: Pending, head: Revision | undefined, op: Operation): Revision | undefined {
    const actor = pending.actor
    const conflict = () => {
      const id = crypto.randomUUID()
      pending.conflict = { id, actor, operation: op, head: pending.base }
      pending.result.conflict = id
      return undefined
    }
    if (!head) {
      if (op.action !== 'create' || op.base !== 0) throw new DriveError(404, 'Missing file')
      return { rev: 1, path: op.path, text: op.text, deleted: false, actor, op: op.op }
    }
    if (op.action === 'create') throw new DriveError(409, 'File exists')
    const next = { ...head, rev: head.rev + 1, op: op.op, actor }
    const base = this.revision(op.base)
    if (op.action === 'edit') {
      if (head.deleted || base.deleted) return conflict()
      const text = reconcile(base.text, head.text, op.text)
      if (text === null) return conflict()
      next.text = text
    } else {
      if (op.base !== head.rev) return conflict()
      switch (op.action) {
        case 'delete': next.deleted = true; break
        case 'rename':
          if (head.deleted) return conflict()
          next.path = op.path
          break
        case 'restore': {
          const source = this.revision(op.revision)
          next.text = source.text
          next.path = source.path
          next.deleted = source.deleted
          break
        }
        case 'resolve':
          const open = this.read<Conflict>('SELECT data FROM conflicts WHERE id=? AND resolved IS NULL', op.conflict)
          if (!open) throw new DriveError(409, 'Conflict no longer open')
          if (this.projection && open.actor !== actor) throw new DriveError(403, 'Conflict belongs to another device')
          pending.resolved = op.conflict
          next.text = op.text
          next.deleted = false
          break
      }
    }
    if (next.text === head.text && next.path === head.path && next.deleted === head.deleted) return
    return next
  }

  // A failed upload or ambiguous response leaves the intent available to the next request.
  private async publish() {
    const pending = this.read<Pending>('SELECT data FROM pending WHERE slot=1')
    if (!pending) return
    const { actor, op, input, base, operation } = pending
    let { revision, conflict, resolved, result } = pending
    const hash = revision && await digest(revision.text)
    if (revision && hash) {
      try {
        await this.storage.put(hash, revision.text)
      } catch (error) {
        console.error('[drive] checkpoint storage failed', error)
        throw new DriveError(503, 'Checkpoint storage unavailable')
      }
    }
    if (this.projection && operation && revision) {
      const status = await this.projection.write(actor, this.revision(base), revision)
      if (status === 'conflict') {
        conflict = { id: crypto.randomUUID(), actor, operation, head: base }
        result = { rev: base, conflict: conflict.id }
        revision = undefined
        resolved = undefined
      } else {
        // A title change derives a new path in the same directory write.
        revision.path = status.path
      }
    }
    this.storage.transaction(() => {
      if ((this.head()?.rev ?? 0) !== base) throw new DriveError(409, 'Head moved')
      if (revision && hash && pending.update) {
        this.sql('INSERT INTO revisions VALUES (?,?,?)', revision.rev, JSON.stringify(revision), hash)
        this.sql('INSERT INTO updates VALUES (?,?)', revision.rev, pending.update)
        if (revision.rev % 32 === 0) {
          const state = encode(Y.encodeStateAsUpdate(this.document()))
          this.sql('DELETE FROM updates')
          this.sql('INSERT INTO updates VALUES (?,?)', revision.rev, state)
        }
      }
      if (conflict) this.sql('INSERT INTO conflicts VALUES (?,?,NULL)', conflict.id, JSON.stringify(conflict))
      if (resolved) this.sql('UPDATE conflicts SET resolved=? WHERE id=?', result.rev, resolved)
      this.sql('INSERT INTO receipts VALUES (?,?,?,?)', actor, op, input, JSON.stringify(result))
      this.sql('DELETE FROM pending')
    })
  }
}
