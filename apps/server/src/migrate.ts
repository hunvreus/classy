import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function migrate(file: string, migrations = 'packages/server/db/migrations') {
  // SQLite ignores foreign_keys changes inside a transaction. A table rebuild
  // must not cascade deletes into children while the old table is dropped.
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false })
  try {
    db.exec('pragma journal_mode=wal; begin immediate')
    db.exec('create table if not exists directory_migrations(name text primary key, checksum text not null)')
    const files = readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()
    if (!files.length) throw new Error('No directory migrations found')
    const applied = db.prepare('select name, checksum from directory_migrations').all()
    const previous = new Map(applied.map(row => [row.name, row.checksum]))
    for (const name of previous.keys()) {
      if (!files.includes(String(name))) throw new Error('Database is newer than this server or has unknown migrations')
    }

    // Extension filenames can sort before a previously applied core migration.
    const pending: Array<{ name: string; checksum: string; sql: string }> = []
    for (const name of files) {
      const sql = readFileSync(join(migrations, name), 'utf8')
      const checksum = createHash('sha256').update(sql).digest('hex')
      if (!previous.has(name)) pending.push({ name, checksum, sql })
      else if (previous.get(name) !== checksum) throw new Error('Migration mismatch at ' + name)
    }
    for (const { name, checksum, sql } of pending) {
      db.exec(sql)
      db.prepare('insert into directory_migrations values (?, ?)').run(name, checksum)
    }
    if (pending.length) {
      const violation = db.prepare('pragma foreign_key_check').get()
      if (violation) throw new Error('Migration foreign key violation in ' + violation.table)
    }
    db.exec('commit')
  } finally {
    db.close()
  }
}
