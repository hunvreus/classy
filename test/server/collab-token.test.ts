import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { issueCollabToken, verifyCollabToken } from '@/server/collab/token'

describe('collab tokens', () => {
  it('requires explicit write access', () => {
    process.env.COLLAB_TOKEN_SECRET = 'test-secret'

    const token = issueCollabToken({
      userId: 'user-1',
      noteId: 'note-1',
      room: 'note:note-1',
      access: 'write',
    })

    expect(verifyCollabToken(token)).toMatchObject({
      userId: 'user-1',
      noteId: 'note-1',
      room: 'note:note-1',
      access: 'write',
    })

    const tokenWithoutAccess = signToken({
      userId: 'user-1',
      noteId: 'note-1',
      room: 'note:note-1',
      exp: Math.floor(Date.now() / 1000) + 60,
    })

    expect(verifyCollabToken(tokenWithoutAccess)).toBeNull()
  })
})

function signToken(payload: Record<string, unknown>) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const signature = createHmac('sha256', 'test-secret').update(body).digest('base64url')
  return `${body}.${signature}`
}
