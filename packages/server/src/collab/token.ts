import { createHmac, timingSafeEqual } from 'node:crypto'

export type CollabTokenPayload = {
  userId: string
  noteId: string
  room: string
  access: 'write'
  exp: number
}

const DEFAULT_TTL_SECONDS = 60

export function issueCollabToken(payload: Omit<CollabTokenPayload, 'exp'>, ttlSeconds = DEFAULT_TTL_SECONDS) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds
  const body = base64UrlEncode(JSON.stringify({ ...payload, exp }))
  const signature = sign(body)
  return `${body}.${signature}`
}

export function verifyCollabToken(token: string): CollabTokenPayload | null {
  const [body, signature] = token.split('.')
  if (!body || !signature) {
    return null
  }

  const expectedSignature = sign(body)
  if (!safeEqual(signature, expectedSignature)) {
    return null
  }

  const decoded = base64UrlDecode(body)
  if (!decoded) {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(decoded)
  } catch {
    return null
  }

  if (!isPayload(parsed)) {
    return null
  }

  if (parsed.exp <= Math.floor(Date.now() / 1000)) {
    return null
  }

  return parsed
}

function getSecret() {
  const secret = process.env.COLLAB_TOKEN_SECRET

  if (!secret) {
    throw new Error('Missing COLLAB_TOKEN_SECRET.')
  }

  return secret
}

function sign(value: string) {
  return createHmac('sha256', getSecret()).update(value).digest('base64url')
}

function safeEqual(left: string, right: string) {
  const leftBuffer = Buffer.from(left)
  const rightBuffer = Buffer.from(right)

  if (leftBuffer.length !== rightBuffer.length) {
    return false
  }

  return timingSafeEqual(leftBuffer, rightBuffer)
}

function base64UrlEncode(value: string) {
  return Buffer.from(value, 'utf8').toString('base64url')
}

function base64UrlDecode(value: string) {
  try {
    return Buffer.from(value, 'base64url').toString('utf8')
  } catch {
    return null
  }
}

function isPayload(value: unknown): value is CollabTokenPayload {
  if (!value || typeof value !== 'object') {
    return false
  }

  const candidate = value as Partial<CollabTokenPayload>
  return (
    typeof candidate.userId === 'string' &&
    typeof candidate.noteId === 'string' &&
    typeof candidate.room === 'string' &&
    candidate.access === 'write' &&
    typeof candidate.exp === 'number'
  )
}
