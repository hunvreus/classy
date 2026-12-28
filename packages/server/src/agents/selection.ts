type Presence = {
  status: string
  updatedAt: string
  expiresAt: string
  selection?: Record<string, unknown> | null
}

function collapseAt(presence: Presence) {
  const { anchor, head } = presence.selection ?? {}
  if (presence.status !== 'completed' || typeof head !== 'number' || typeof anchor !== 'number' || anchor === head) return Infinity
  return Date.parse(presence.updatedAt) + 1500
}

export function nextPresenceUpdate(presence: Presence) {
  return Math.min(Date.parse(presence.expiresAt), collapseAt(presence))
}

export function currentPresence<T extends Presence>(presence: T) {
  if (Date.now() < collapseAt(presence)) return presence
  const head = presence.selection?.head
  return typeof head === 'number' ? { ...presence, selection: { anchor: head, head } } : presence
}
