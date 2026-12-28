declare module 'y-websocket/bin/utils' {
  import type { IncomingMessage } from 'node:http'
  import type { EventEmitter } from 'node:events'
  import type WebSocket from 'ws'
  import type * as Y from 'yjs'

  type Connection = Pick<WebSocket, 'binaryType' | 'close' | 'ping' | 'readyState'> & Pick<EventEmitter, 'on'> & {
    send(data: Uint8Array, options: object, done: (error?: Error) => void): void
  }

  export type WSSharedDoc = Y.Doc & {
    name: string
    conns: Map<unknown, Set<number>>
    whenInitialized?: Promise<unknown>
  }

  export const docs: Map<string, WSSharedDoc>
  export function getYDoc(docname: string, gc?: boolean): WSSharedDoc
  export function setupWSConnection(conn: Connection, req: IncomingMessage, opts?: { docName?: string; gc?: boolean }): void
  export function setContentInitializor(f: (ydoc: Y.Doc) => Promise<void>): void
  export function setPersistence(persistence: {
    bindState: (docName: string, doc: WSSharedDoc) => void
    writeState: (docName: string, doc: WSSharedDoc) => Promise<unknown>
    provider: unknown
  } | null): void
  export function getPersistence(): unknown
}
