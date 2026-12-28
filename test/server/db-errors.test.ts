import { describe, expect, it } from 'vitest'

import { ApiError } from '@/server/api-error'
import { isUniqueViolation, runUniqueMutation } from '@/server/db-errors'

describe('database error helpers', () => {
  it('detects SQLite unique violations directly', () => {
    expect(isUniqueViolation({ code: 'SQLITE_CONSTRAINT_UNIQUE' })).toBe(true)
  })

  it('detects SQLite unique violations nested under causes', () => {
    expect(isUniqueViolation(new Error('query failed', { cause: { code: 'SQLITE_CONSTRAINT_UNIQUE' } }))).toBe(true)
  })

  it('ignores unrelated errors', () => {
    expect(isUniqueViolation(new Error('query failed', { cause: { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' } }))).toBe(false)
  })

  it('maps unique mutation conflicts to ApiError conflicts', async () => {
    await expect(
      runUniqueMutation(async () => {
        throw new Error('query failed', { cause: { code: 'SQLITE_CONSTRAINT_UNIQUE' } })
      }, 'Name conflict'),
    ).rejects.toMatchObject({
      message: 'Name conflict',
      status: 409,
    } satisfies Partial<ApiError>)
  })
})
