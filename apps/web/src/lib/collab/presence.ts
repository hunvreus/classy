import { colorLight } from '@/lib/collab/palette'
import { getUserLabel } from '@/lib/workspace/display'

export type CollabUserInput = {
  email?: string | null
  handle?: string | null
  id: string
  image?: string | null
  kind?: 'agent' | 'user'
  name?: string | null
}

export type CollabUser = {
  email: string | null
  handle: string | null
  id: string
  image: string | null
  kind: 'agent' | 'user'
  name: string | null
}

export type CollabAwarenessUser = Omit<CollabUser, 'name'> & {
  color: string
  colorLight: string
  displayName: string | null
  name: string
}

/**
 * Normalizes session user fields without turning fallback labels into names.
 * Empty strings become null; id remains the required stable identity.
 */
export function toCollabUser(user: CollabUserInput): CollabUser {
  return {
    email: stringOrNull(user.email),
    handle: stringOrNull(user.handle),
    id: user.id,
    image: stringOrNull(user.image),
    kind: user.kind ?? 'user',
    name: stringOrNull(user.name),
  }
}

/**
 * Builds the Yjs awareness user payload.
 * y-codemirror renders remote carets from `name`, so this must be a label.
 */
export function toCollabAwarenessUser(user: CollabUser, color: string): CollabAwarenessUser {
  return {
    ...user,
    color,
    colorLight: colorLight(color),
    displayName: user.name,
    name: getUserLabel(user),
  }
}

export function toCollabAwarenessAgent(input: {
  color: string
  id: string
  name: string
}): CollabAwarenessUser {
  const user = toCollabUser({
    id: input.id,
    kind: 'agent',
    name: input.name,
  })

  return toCollabAwarenessUser(user, input.color)
}

function stringOrNull(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}
