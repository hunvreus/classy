import { env } from 'cloudflare:workers'
import type { EditorAccess } from './editor-access'

export const bindings = env as {
  EVENTS: DurableObjectNamespace
  DOCUMENTS: DurableObjectNamespace
  EDITOR_ACCESS: DurableObjectNamespace<EditorAccess>
  DIRECTORY: D1Database
  BYTES: R2Bucket
  EMAIL?: SendEmail
}
