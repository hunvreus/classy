import { z } from 'zod'

const blockSchema = z.object({
  markdown: z.string(),
})

const editOperationSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('replace_block'),
    ref: z.string().min(1),
    block: blockSchema,
  }),
  z.object({
    op: z.literal('insert_before'),
    ref: z.string().min(1).optional(),
    blocks: z.array(blockSchema).min(1),
  }),
  z.object({
    op: z.literal('insert_after'),
    ref: z.string().min(1).optional(),
    blocks: z.array(blockSchema).min(1),
  }),
  z.object({
    op: z.literal('delete_block'),
    ref: z.string().min(1),
  }),
  z.object({
    op: z.literal('replace_range'),
    fromRef: z.string().min(1),
    toRef: z.string().min(1),
    blocks: z.array(blockSchema),
  }),
  z.object({
    op: z.literal('find_replace_in_block'),
    ref: z.string().min(1),
    oldText: z.string().min(1),
    newText: z.string(),
    occurrence: z.enum(['first', 'all']).optional(),
  }),
  z.object({
    op: z.literal('find_replace_in_doc'),
    oldText: z.string().min(1),
    newText: z.string(),
    occurrence: z.enum(['first', 'all']).optional(),
  }),
])

export const editBodySchema = z.object({
  baseToken: z.string().min(1),
  operations: z.array(editOperationSchema).min(1),
})

const anchorSchema = z.object({
  blockRef: z.string().min(1).nullable().optional(),
  prefix: z.string().nullable().optional(),
  quote: z.string().min(1),
  suffix: z.string().nullable().optional(),
})

const singleOperationSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('comment.add'),
    anchor: anchorSchema,
    text: z.string().trim().min(1),
  }),
  z.object({
    type: z.literal('comment.reply'),
    markId: z.string().min(1),
    resolve: z.boolean().optional(),
    text: z.string().trim().min(1),
  }),
  z.object({
    type: z.literal('comment.resolve'),
    markId: z.string().min(1),
  }),
  z.object({
    type: z.literal('comment.unresolve'),
    markId: z.string().min(1),
  }),
  z.object({
    type: z.literal('rewrite.apply'),
    content: z.string(),
  }),
])

const baseToken = z.string().min(1)
export const operationBodySchema = z.union([
  z.object({ baseToken, operations: z.array(singleOperationSchema).min(1) }),
  singleOperationSchema.and(z.object({ baseToken })).transform(({ baseToken, ...operation }) => ({
    baseToken, operations: [operation],
  })),
])

export type AgentOperation = z.infer<typeof singleOperationSchema>
export type AgentEditOperation = z.infer<typeof editOperationSchema>
