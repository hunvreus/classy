export type VersionActorInput = {
  desktop?:boolean
  agentId?: string | null
  firstSeenAt: string
  kind?: 'agent' | 'user'
  lastSeenAt: string
  userId?: string | null
}
