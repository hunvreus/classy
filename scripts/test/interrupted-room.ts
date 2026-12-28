import { Room as ProductionRoom, type Projection, type Storage } from '../../packages/server/src/drive/room'

export type { Projection, Storage }

// Only the first server process in the signed-in integration uses this adapter.
export class Room extends ProductionRoom {
  constructor(storage: Storage, projection?: Projection) {
    super({
      ...storage,
      async put(hash, text) {
        if (text.endsWith('interrupt-before')) throw new Error('Simulated unavailable storage')
        await storage.put(hash, text)
        if (text.endsWith('interrupt-after')) throw new Error('Simulated lost acknowledgement')
      },
    }, projection)
  }
}
