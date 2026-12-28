import type { Doc } from 'yjs'
import type { VersionActorInput } from '@/server/workspace/version-types'
import type { VersionEditInput } from '@/server/workspace/version-attribution'
import { flushRoomState } from './state'

type Options = {
  debounce: number
  maxInterval: number
  deferRewrite: (rewrite: () => Promise<void>) => void
  rejected: () => void
}

// One writer belongs to one Y.Doc. A replacement room with the same name
// never inherits the old room's timers, attribution, or in-flight promise.
export class RoomWriter {
  private debounce?: ReturnType<typeof setTimeout>
  private deadline?: ReturnType<typeof setTimeout>
  private readonly actors = new Map<string, VersionActorInput>()
  private readonly edits: VersionEditInput[] = []
  private running?: Promise<boolean>
  private dirty = false
  private requested = false
  private closing = false
  private forceVersion = false
  private rejected = false

  constructor(private readonly noteId: string, private readonly doc: Doc, private readonly options: Options) {}

  record(actor: VersionActorInput, edit: VersionEditInput | null) {
    if (this.rejected) return
    const key = actor.kind === 'agent' ? 'agent:' + actor.agentId : 'user:' + actor.userId
    const previous = this.actors.get(key)
    this.actors.set(key, { ...actor, firstSeenAt: previous?.firstSeenAt ?? actor.firstSeenAt })
    if (edit) this.edits.push(edit)
    this.dirty = true
    this.schedule()
  }

  private schedule() {
    const save = () => {
      void this.flush().catch(error => {
        if (!this.closing) console.error('[collab-ws] flush failed', { noteId: this.noteId, error })
      })
    }
    clearTimeout(this.debounce)
    this.debounce = setTimeout(save, this.options.debounce)
    this.deadline ??= setTimeout(save, this.options.maxInterval)
  }

  clearTimers() {
    clearTimeout(this.debounce)
    clearTimeout(this.deadline)
    this.debounce = this.deadline = undefined
  }

  get hasPendingEdits() {
    return this.dirty || Boolean(this.running)
  }

  flush(reason: 'edit' | 'write' | 'close' = 'edit'): Promise<boolean> {
    this.closing ||= reason === 'close'
    if (!this.dirty) return this.running ?? Promise.resolve(!this.rejected)
    this.forceVersion ||= reason === 'write'
    this.requested = true
    return this.running ??= this.drain()
  }

  private async drain() {
    try {
      while (this.requested) {
        this.requested = this.dirty = false
        this.clearTimers()
        const batch = new Map(this.actors)
        const edits = this.edits.slice()
        const forceVersion = this.closing || this.forceVersion
        this.forceVersion = false
        const result = await flushRoomState(this.noteId, this.doc, [...batch.values()], edits, {
          forceVersion,
          trigger: this.closing ? 'close' : 'edit',
          deferRewrite: this.options.deferRewrite,
        })
        if (result.rejected) {
          this.rejected = true
          this.dirty = this.requested = false
          this.clearTimers()
          this.options.rejected()
          return false
        }
        this.edits.splice(0, edits.length)
        if (result.versionId) {
          // A later edit by the same person has a new record, even if its
          // timestamp fell in the same millisecond as this snapshot.
          for (const [key, actor] of batch) {
            if (this.actors.get(key) === actor) this.actors.delete(key)
          }
        }
      }
      return true
    } catch (error) {
      this.dirty = true
      if (!this.closing) this.schedule()
      throw error
    } finally {
      this.running = undefined
    }
  }
}
