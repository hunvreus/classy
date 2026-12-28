import { getTableColumns } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { user } from '@/db/auth-schema'
import { authUserAdditionalFields } from '@/lib/auth/additional-fields'

it('keeps Classy profile fields under the control of the profile service', () => {
  for (const field of Object.values(authUserAdditionalFields)) expect(field).toMatchObject({ input: false })
})

it('maps Better Auth additional fields to Drizzle properties before SQL naming', () => {
  const columns = getTableColumns(user)
  for (const [key, field] of Object.entries(authUserAdditionalFields)) {
    const property = 'fieldName' in field ? String(field.fieldName) : key
    expect(Object.hasOwn(columns, property)).toBe(true)
  }
  expect(columns.defaultWorkspaceId.name).toBe('default_workspace_id')
})
