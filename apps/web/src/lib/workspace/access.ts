const ACCESS_LEVELS = ['view', 'comment', 'edit', 'full_access'] as const

export type AccessLevel = (typeof ACCESS_LEVELS)[number]
export type AgentAccessLevel = AccessLevel
export const AGENT_ACCESS_LEVELS = ['view', 'comment', 'edit', 'full_access'] as const satisfies ReadonlyArray<AgentAccessLevel>

const ACCESS_RANK: Record<AccessLevel, number> = {
  view: 1,
  comment: 2,
  edit: 3,
  full_access: 4,
}

export function isAccessLevel(value: string): value is AccessLevel {
  return ACCESS_LEVELS.some((level) => level === value)
}

export function hasRequiredAccess(current: AccessLevel, required: AccessLevel) {
  return ACCESS_RANK[current] >= ACCESS_RANK[required]
}

export function maxAccess(current: AccessLevel | null, candidate: AccessLevel): AccessLevel {
  if (!current) return candidate
  return ACCESS_RANK[current] >= ACCESS_RANK[candidate] ? current : candidate
}
