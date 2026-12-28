import { z } from 'zod'

export const id = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/)
const path = z.string().min(1).max(180).normalize().regex(/^[^./\\:*?"<>|\x00-\x1f][^/\\:*?"<>|\x00-\x1f]*\.md$/i)
export const driveTextLimit = 128_000
const text = z.string().max(driveTextLimit, 'Shorten your copy to 128,000 characters or fewer.').refine(
  value => !value.includes('\0') && new TextDecoder().decode(new TextEncoder().encode(value)) === value,
  'Remove invalid characters before publishing.',
)
export { text as driveText }
export const newMarkdown = z.object({ op: id, parent: id.nullable(), path, text }).strict()
const request = z.object({ op: id, base: z.number().int().nonnegative() })
export const operation = z.discriminatedUnion('action', [
  request.extend({ action: z.literal('create'), path, text }),
  request.extend({ action: z.literal('edit'), text }),
  request.extend({ action: z.literal('rename'), path }),
  request.extend({ action: z.literal('delete') }),
  request.extend({ action: z.literal('resolve'), conflict: id, text }),
  request.extend({ action: z.literal('restore'), revision: z.number().int().positive() }),
])
export type Operation = z.infer<typeof operation>
export type Revision = { rev: number, path: string, text: string, deleted: boolean, actor: string, op: string }
export type Conflict = { id: string, actor: string, operation: Operation, head: number }
export type Snapshot = Revision & { state: string, conflicts: Conflict[] }
export type Receipt = { rev: number, conflict?: string }

export function markdownFilename(title: string, file: string) {
  const name = title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '_')
  return (name || file) + '.md'
}
