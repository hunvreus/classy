import { z } from 'zod'

const id = z.string().min(1)
export const note = z.object({ noteId: id })
export const stateRequest = note.extend({ includeState: z.boolean().optional() })
export const checkpoint = z.object({ workspaceId: id, noteIds: z.array(id).min(1), closeEditors: z.boolean().optional() })
export const invalidate = z.object({
  workspaceId: id.optional(),
  noteIds: z.array(id).min(1).optional(),
  userIds: z.array(id).min(1).optional(),
}).refine(scope => Boolean(scope.workspaceId || scope.noteIds || scope.userIds))
export const rewrite = note.extend({
  expectedContent: z.string().optional(),
  source: z.object({ name: z.string(), updatedAt: id }).optional(),
  lease: z.object({ id, lockedBy: id, attempts: z.int().positive() }).optional(),
  actor: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('agent'), agentId: id }),
    z.object({ kind: z.literal('user'), userId: id, desktop: z.boolean().optional() }),
  ]),
  replacements: z.array(z.object({ from: z.int(), to: z.int(), oldText: z.string(), newText: z.string() })),
})
export const presence = note.extend({
  agentId: id,
  workspaceId: id,
  name: z.string(),
  status: z.string(),
  updatedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  summary: z.string().nullable().default(null),
  instanceId: z.string().nullable().default(null),
  selection: z.object({ anchor: z.number(), head: z.number() }).nullable().catch(null),
})

export const rewriteResult = z.object({ status: z.enum(['applied', 'conflict', 'inactive']) })
export const stateResult = z.discriminatedUnion('status', [
  z.object({ status: z.literal('active'), content: z.string(), initialState: z.string().optional() }),
  z.object({ status: z.literal('inactive') }),
])
export const presenceResult = z.object({ status: z.enum(['applied', 'inactive']) })
export const presenceList = z.object({ presence: z.array(presence) })

export type Checkpoint = z.infer<typeof checkpoint>
export type CollabInvalidationPayload = z.infer<typeof invalidate>
export type CollabRewriteResult = z.infer<typeof rewriteResult>
export type CollabStateResult = z.infer<typeof stateResult>
export type Rewrite = z.infer<typeof rewrite>
export type CollabAgentPresencePayload = Omit<z.infer<typeof presence>, 'selection'> & {
  selection: Record<string, unknown> | null
}

export type CollabHooks = {
  rewrite(input: Rewrite): Promise<CollabRewriteResult['status']>
  checkpoint(input: Checkpoint): Promise<void>
  state(noteId: string, includeState?: boolean): Promise<CollabStateResult>
  invalidate(payload: CollabInvalidationPayload): Promise<void>
  presence(payload: CollabAgentPresencePayload): Promise<z.infer<typeof presenceResult>>
  agents(noteId: string): Promise<CollabAgentPresencePayload[]>
}
