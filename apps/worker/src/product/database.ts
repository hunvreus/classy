import type { Transaction } from '@/db/operations'
import { ApiError } from '@/server/api-error'
import type { SQL } from 'drizzle-orm'
import { SQLiteAsyncDialect } from 'drizzle-orm/sqlite-core'
import { drizzle, type AsyncRemoteCallback } from 'drizzle-orm/sqlite-proxy'
import * as app from '@/db/app-schema'
import * as auth from '@/db/auth-schema'
import { bindings } from './bindings'

const schema = { ...app, ...auth }
const source = bindings.DIRECTORY
const dialect = new SQLiteAsyncDialect()

function prepare(query: string, params: unknown[]) {
  return source.prepare(query).bind(...params.map(p => p instanceof Uint8Array ? Array.from(p) : p))
}

function values(row: unknown[]) {
  return row.map(value => Array.isArray(value) ? Buffer.from(value) : value)
}

// Drizzle emits anonymous parameters. Skip quoted text and comments when
// identifying either placeholders or the command following a WITH clause.
const tokens = /'[^']*'|"[^"]*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\/|[()?]|\b(?:select|insert|update|delete|replace)\b/gi

function command(sql: string) {
  const text = sql.trimStart()
  if (!/^with\b/i.test(text)) return text
  let depth = 0
  for (const token of text.matchAll(tokens)) {
    if (token[0] === '(') depth++
    else if (token[0] === ')') depth--
    else if (!depth && /^[a-z]/i.test(token[0])) return text.slice(token.index)
  }
  throw new Error('Expected a D1 command after WITH')
}

function jsonValue(value: unknown) {
  return value instanceof Uint8Array ? { hex: Buffer.from(value).toString('hex') } : value
}

function jsonField(source: string, index: number) {
  return `coalesce(unhex(${source} ->> '$[${index}].hex'), ${source} ->> '$[${index}]')`
}

// A failed condition must abort the batch. A zero-row UPDATE would still
// let the remaining statements run. Successful checks never write a row.
function rejectIf(condition: string, params: unknown[]) {
  // When the read already used all 100 D1 slots, share the first slot
  // between two inputs so the expected result still fits in the statement.
  if (params.length > 100) {
    let index = 0
    condition = condition.replace(tokens, token => token === '?' && index < 2 ? jsonField('?1', index++) : token)
    params = [JSON.stringify(params.slice(0, 2).map(jsonValue)), ...params.slice(2)]
  }
  return prepare(`insert into transaction_checks(stale) select 1 where ${condition}`, params)
}

// Recheck the exact projection the callback used, including missing rows.
// Single-row reads use native bindings. Lists use one JSON binding and a
// position per result so duplicates and changes in order remain observable.
function readCheck(query: string, params: unknown[], rows: unknown[][]) {
  if (!rows.length) return rejectIf(`exists (${query})`, params)
  const first = rows[0]
  if (rows.length === 1 && params.length + first.length <= 100) {
    const columns = first.map((_, i) => 'c' + i)
    const changed = columns.map(c => `+${c} collate binary is not ?`).join(' or ')
    return rejectIf(`(with observed(${columns.join(',')}) as (${query})
      select count(*) <> 1 or ${changed} from observed)`, [...params, ...first])
  }
  const fields = first.map((_, i) => `${jsonField('value', i)} collate binary`)
  return rejectIf(`(with observed as (select row_number() over (), * from (${query}))
    select (select count(*) from observed) <> ${rows.length} or exists (
      select key + 1, ${fields.join(',')} from json_each(?)
      except select * from observed
    ))`, [...params, JSON.stringify(rows.map(row => row.map(jsonValue)))])
}

type Plan = { writes: D1PreparedStatement[]; checks?: D1PreparedStatement[] }

// D1 commits one batch atomically. Transaction callbacks read first and stage
// writes. No callback can read its own staged changes or use RETURNING.
function connection(plan?: Plan) {
  const written = new Set<string>()
  const execute: AsyncRemoteCallback = async (sql, params, method) => {
    if (plan && ['begin', 'commit', 'rollback'].includes(sql)) return { rows: [] }
    const statement = prepare(sql, params)
    const operation = command(sql)
    if (/^select\b/i.test(operation)) {
      for (const match of sql.matchAll(/\b(?:from|join)\s+["`]?([\w]+)/gi)) {
        if (written.has(match[1])) throw new Error('D1 cannot read staged changes to ' + match[1])
      }
      const rows = (await statement.raw<unknown[]>()).map(values)
      plan?.checks?.push(readCheck(sql, params, rows))
      return { rows: method === 'get' ? rows[0] : rows }
    }
    if (plan) {
      if (method !== 'run') throw new Error('Unsupported D1 transaction result')
      const table = operation.match(/^(?:insert(?: or \w+)? into|replace into|update|delete from)\s+["`]?([\w]+)/i)?.[1]
      if (!table) throw new Error('Unrecognized staged D1 statement')
      written.add(table)
      plan.writes.push(statement)
      return { rows: [] }
    }
    const response = await statement.run<Record<string, unknown>>()
    const rows = response.results.map(row => values(Object.values(row)))
    return { rows: method === 'get' ? rows[0] : rows }
  }
  return drizzle(execute, { schema })
}

export const db = connection()
db.transaction = callback => commit(callback)

// An explicit decision replaces read replay for operations such as document
// checkpoints. Their guard must cover every input used to prepare the writes.
export function transactionAt<T>(basis: SQL, callback: (tx: Transaction) => Promise<T>) {
  return transactionWithSnapshot(basis, async () => {
    const { sql, params } = dialect.sqlToQuery(basis)
    const revision = await prepare(sql, params).first<string | number>('revision')
    return { revision }
  }, callback)
}

// The snapshot query must select the same scalar basis as its revision.
// Reading them together avoids a second round trip and a split snapshot.
export function transactionWithSnapshot<Row extends { revision: string | number | null }, T>(
  basis: SQL, read: (tx: Transaction) => Promise<Row | undefined>,
  callback: (tx: Transaction, row: Row | undefined) => Promise<T>,
) {
  const query = dialect.sqlToQuery(basis)
  return commit(async (tx, checks) => {
    const row = await read(tx)
    checks.push(rejectIf(`(${query.sql}) is not ?`, [...query.params, row?.revision ?? null]))
    return callback(tx, row)
  }, false)
}

async function commit<T>(
  callback: (tx: Transaction, checks: D1PreparedStatement[]) => Promise<T>, replay = true,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const checks: D1PreparedStatement[] = []
    const writes: D1PreparedStatement[] = []
    const plan = { writes, checks: replay ? checks : undefined }
    const result = await connection(plan).transaction(tx => callback(tx, checks))
    if (!writes.length) return result
    try {
      await source.batch([...checks, ...writes])
      return result
    } catch (error) {
      // Only this constraint proves the entire batch failed before its first write.
      if (!String(error).includes('transaction_read_conflict')) throw error
      if (attempt >= 5) throw new ApiError(409, 'Workspace changed. Retry the request.')
      await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 10 + Math.random() * 30))
    }
  }
}

export const provider = 'sqlite'
export const checkDatabase = () => source.prepare('select 1').first()
export async function queryRows<T extends Record<string, unknown>>(query: SQL) {
  const { sql, params } = dialect.sqlToQuery(query)
  if (!/^select\b/i.test(command(sql))) throw new Error('Expected directory read')
  return (await prepare(sql, params).all<T>()).results
}
