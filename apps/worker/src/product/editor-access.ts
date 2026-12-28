import { DurableObject } from 'cloudflare:workers'
import { readRoomEditors, type RoomCheck } from '@/server/collab/access'

type Batch = {
  checks: RoomCheck[]
  result: Promise<Map<string, string>[]>
}

// Collect concurrent rooms before reading D1. A later request can never
// join an in-flight read or reuse an earlier authorization decision.
export class EditorAccess extends DurableObject {
  private pending?: Batch

  async check(noteId: string, userIds: string[]) {
    const batch = this.pending ??= this.collect()
    const slot = batch.checks.push({ noteId, userIds }) - 1
    if (batch.checks.length === 64) this.pending = undefined
    return (await batch.result)[slot]
  }

  private collect(): Batch {
    const checks: RoomCheck[] = []
    const result = new Promise<void>(resolve => setTimeout(resolve, 20)).then(() => {
      if (this.pending?.checks === checks) this.pending = undefined
      return readRoomEditors(checks)
    })
    return { checks, result }
  }
}
