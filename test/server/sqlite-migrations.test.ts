import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { migrate } from '../../apps/server/src/migrate'

const baseline = readFileSync('packages/server/db/migrations/0000_initial.sql', 'utf8')

it('creates the complete directory and reopens a populated database without reapplying the baseline', () => {
  const dir = mkdtempSync(join(tmpdir(), 'classy-directory-'))
  const path = join(dir, 'directory.sqlite')
  try {
    migrate(path)
    const db = new DatabaseSync(path)
    try {
      expect(db.prepare('select name from directory_migrations').all()).toEqual([{ name: '0000_initial.sql' }])
      for (const table of ['members', 'shares']) {
        expect(db.prepare(`pragma index_list('${table}')`).all())
          .toContainEqual(expect.objectContaining({ name: table.slice(0, -1) + '_invite_unique', unique: 1 }))
      }
      db.exec(`insert into user(id, name, email) values ('u', 'User', 'user@example.org');
        insert into workspaces(id, created_by_user_id, handle, name, created_at, updated_at)
          values ('w', 'u', 'ws', 'Workspace', 'now', 'now');
        insert into notes(id, workspace_id, name, content, created_at, updated_at)
          values ('n', 'w', 'Note', 'first', 'now', 'now');`)
      const search = db.prepare('select name from note_search where note_search match ?')
      expect(search.all('first')).toEqual([{ name: 'Note' }])
      db.exec("update notes set content='second'")
      expect(search.all('first')).toEqual([])
      expect(search.all('second')).toEqual([{ name: 'Note' }])
      expect(db.prepare('select revision, action from workspace_changes order by revision').all()).toEqual([
        { revision: 1, action: 'create' }, { revision: 2, action: 'edit' },
      ])
      db.exec("insert into note_outlines values ('n', '[]')")
      migrate(path)
      expect(db.prepare('select headings from note_outlines').get()).toEqual({ headings: '[]' })
      expect(db.prepare("pragma index_list('workspace_changes')").all())
        .toContainEqual(expect.objectContaining({ name: 'change_by_structure', partial: 1 }))
      expect(search.all('second')).toEqual([{ name: 'Note' }])
      expect(db.prepare("select name from sqlite_schema where name in ('directory_clock', 'workspace_clocks')").all()).toEqual([])
      expect(() => db.exec('insert into transaction_checks values(1)')).toThrow('transaction_read_conflict')
      expect(db.prepare('select * from transaction_checks').all()).toEqual([])
      db.exec('delete from notes')
      expect(search.all('second')).toEqual([])
      expect(db.prepare('select * from note_outlines').all()).toEqual([])
      expect(db.prepare('pragma foreign_key_check').all()).toEqual([])
    } finally { db.close() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('reopens a volume, rejects drift and rolls back a failed upgrade', () => {
  const dir = mkdtempSync(join(tmpdir(), 'classy-migrations-'))
  const path = join(dir, 'db')
  try {
    expect(() => migrate(path, dir)).toThrow('No directory migrations')
    const initial = join(dir, '0000.sql')
    writeFileSync(initial, 'create table notes(id text primary key)')
    migrate(path, dir)
    migrate(path, dir)
    writeFileSync(join(dir, '0001.sql'), "insert into notes values ('first'); invalid sql")
    expect(() => migrate(path, dir)).toThrow()
    const db = new DatabaseSync(path)
    try {
      expect(db.prepare('select * from notes').all()).toEqual([])
    } finally { db.close() }
    writeFileSync(initial, 'drop table notes')
    expect(() => migrate(path, dir)).toThrow('Migration mismatch')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('bounds the change journal without expiring quiet files or trash', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('pragma foreign_keys=off')
    db.exec(baseline)
    const insert = db.prepare('insert into workspace_changes values (?, ?, ?, ?, null, null, ?)')
    const revisions = (workspace: string, kind: string) => db.prepare(
      'select revision from workspace_changes where workspace_id=? and kind=? order by revision',
    ).all(workspace, kind).map(row => row.revision)
    insert.run('other', 1, 'file', 'shared', 'edit')
    insert.run('a', 1, 'file', 'shared', 'create')
    insert.run('a', 2, 'folder', 'other', 'trash')
    insert.run('a', 3, 'file', 'gone', 'purge')
    for (let revision = 4; revision <= 4200; revision++) insert.run('a', revision, 'note', 'shared', 'edit')
    expect(revisions('a', 'note')).toHaveLength(4096)
    expect(revisions('a', 'file')).toEqual([1])
    insert.run('a', 4201, 'file', 'gone-again', 'purge')
    for (let revision = 4202; revision <= 8300; revision++) insert.run('a', revision, 'note', 'shared', 'edit')
    expect(revisions('a', 'file')).toEqual([1])
    expect(revisions('a', 'note')).toHaveLength(4096)
    insert.run('a', 8301, 'file', 'shared', 'edit')
    expect(revisions('a', 'file')).toEqual([8301])
    expect(revisions('a', 'note')[0]).toBe(4206)
    expect(revisions('a', 'folder')).toEqual([2])
    expect(revisions('other', 'file')).toEqual([1])
  } finally { db.close() }
})

it('requires a personal owner for API keys and OAuth and cascades workspace blocks', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('pragma foreign_keys=on')
    db.exec(baseline)
    db.exec(`
      insert into user(id, name, email) values ('u', 'User', 'user@example.org');
      insert into workspaces(id, created_by_user_id, handle, name, created_at, updated_at)
        values ('w', 'u', 'ws', 'Workspace', 'now', 'now');
      insert into agents(id, owner_user_id, name, created_at, updated_at, oauth_client_id, selected_workspaces)
        values ('key', 'u', 'Key', 'now', 'now', null, '["w"]'),
               ('app', 'u', 'App', 'now', 'now', 'client', null);
      insert into agent_tokens(id, agent_id, token_hash, token_prefix, created_at, expires_at)
        select id, id, id || '-hash', 'prefix', 'now', 'later' from agents;
      insert into workspace_connections(workspace_id, agent_id, blocked_at)
        values ('w', 'app', 'blocked');
    `)
    expect(() => db.exec('select kind from agents')).toThrow(/no such column/)
    expect(db.prepare('pragma foreign_key_check').all()).toEqual([])
    expect(db.prepare('select token_hash from agent_tokens order by id').all()).toEqual([
      { token_hash: 'app-hash' }, { token_hash: 'key-hash' },
    ])
    expect(db.prepare("select selected_workspaces from agents where id='key'").get()).toEqual({ selected_workspaces: '["w"]' })
    expect(db.prepare('select oauth_client_id, blocked_at from agents join workspace_connections on agent_id=id').get())
      .toEqual({ oauth_client_id: 'client', blocked_at: 'blocked' })
    expect(() => db.exec("update agents set owner_user_id=null")).toThrow(/NOT NULL/)
    expect(() => db.exec("select * from agent_grants")).toThrow(/no such table/)
    db.exec("delete from user where id='u'")
    for (const table of ['agents', 'agent_tokens', 'workspace_connections']) {
      expect(db.prepare('select * from ' + table).all()).toEqual([])
    }
  } finally { db.close() }
})

it('preserves children during a parent table rebuild and rejects dangling references atomically', () => {
  const dir = mkdtempSync(join(tmpdir(), 'classy-migrations-'))
  const path = join(dir, 'db')
  try {
    writeFileSync(join(dir, '0000.sql'), `
      create table parent(id text primary key);
      create table child(id text references parent(id) on delete cascade);
      insert into parent values ('p');
      insert into child values ('p');
    `)
    migrate(path, dir)
    writeFileSync(join(dir, '0001.sql'), `
      pragma foreign_keys=off;
      create table next(id text primary key);
      insert into next select * from parent;
      drop table parent;
      alter table next rename to parent;
      pragma foreign_keys=on;
    `)
    migrate(path, dir)
    const db = new DatabaseSync(path)
    try {
      expect(db.prepare('select id from child').all()).toEqual([{ id: 'p' }])
      writeFileSync(join(dir, '0002.sql'), "insert into child values ('missing')")
      expect(() => migrate(path, dir)).toThrow(/foreign key/i)
      expect(db.prepare('select id from child').all()).toEqual([{ id: 'p' }])
      expect(db.prepare('select count(*) as n from directory_migrations').get()).toEqual({ n: 2 })
    } finally { db.close() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('recognizes an extension migration that sorts before an applied core migration', () => {
  const dir = mkdtempSync(join(tmpdir(), 'classy-migrations-'))
  const path = join(dir, 'db')
  try {
    writeFileSync(join(dir, '0000_initial.sql'), 'create table app(id text primary key)')
    writeFileSync(join(dir, '0001_core.sql'), "insert into app values ('core')")
    migrate(path, dir)
    writeFileSync(join(dir, '0000_extension.sql'), "insert into app values ('extension')")
    migrate(path, dir)
    migrate(path, dir)
    const db = new DatabaseSync(path)
    try {
      expect(db.prepare('select id from app order by id').all()).toEqual([{ id: 'core' }, { id: 'extension' }])
    } finally { db.close() }
    rmSync(join(dir, '0000_extension.sql'))
    writeFileSync(join(dir, '0002_core.sql'), 'select 1')
    expect(() => migrate(path, dir)).toThrow(/newer|unknown/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
