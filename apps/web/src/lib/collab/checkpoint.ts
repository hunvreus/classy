import * as Y from 'yjs'

export function base64ToBytes(value: string) {
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded =
      normalized + "=".repeat((4 - (normalized.length % 4 || 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);

    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }

    return bytes;
  } catch {
    return new Uint8Array();
  }
}

// Only the unconfirmed operations are needed to tell an accepted edit from
// a partially received one. Merging also retains delete-only transactions.
export function pendingEdits(update: Uint8Array, previous?: string) {
  const bytes = previous ? Y.mergeUpdates([base64ToBytes(previous), update]) : update
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(binary)
}

// Insert clocks and deleted ranges are independent. A draft can include
// an acknowledged deletion followed by an entirely offline insertion.
function partiallyDelivered(before: Y.Snapshot, update: Uint8Array) {
  const { structs, ds } = Y.decodeUpdate(update)
  if (structs.some(({ id }) => id.clock < (before.sv.get(id.client) ?? 0))) return true
  for (const [client, deletions] of ds.clients) {
    const prior = before.ds.clients.get(client)
    if (!prior) continue
    let i = 0
    for (const { clock, len } of deletions) {
      while (i < prior.length && prior[i].clock + prior[i].len <= clock) i++
      if (i === prior.length) break
      if (prior[i].clock < clock + len) return true
    }
  }
  return false
}

// Replay only against the matching, authoritative collaboration state. Drive's
// revision has an independent Y.Doc. A pending dependency means the state was
// replaced, in which case the caller must use its ordinary three-way merge.
export function recoverEdits(initialState: string, edits: string, head: string) {
  const bytes = base64ToBytes(initialState)
  const update = base64ToBytes(edits)
  if (!bytes.length || !update.length) return null
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, bytes)
    const before = Y.snapshot(doc)
    if (Y.snapshotContainsUpdate(before, update)) return { text: head, delivered: true }
    const text = doc.getText('content')
    if (text.toString() !== head) return null
    Y.applyUpdate(doc, update)
    if (!Y.snapshotContainsUpdate(Y.snapshot(doc), update)) return null
    return { text: text.toString(), delivered: partiallyDelivered(before, update) }
  } finally {
    doc.destroy()
  }
}
