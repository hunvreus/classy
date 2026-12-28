import { createHash } from 'node:crypto'
import { ApiError } from '@/server/api-error'
import type { AgentEditOperation, AgentOperation } from './requests'

export type SnapshotNote = {
  id: string
  workspaceId: string
  name: string
  updatedAt: string
  content: string
}

export type AgentEditSelection = { anchor: number; head: number }

export function snapshotForNote(note: SnapshotNote, content = note.content) {
  const base = mutationBase(note, content)
  const baseHash = base.token.slice('mt1:'.length)
  return {
    note: {
      id: note.id,
      workspaceId: note.workspaceId,
      name: note.name,
    },
    markdown: content,
    mutationBase: base,
    blocks: splitBlocks(content).map((markdown, index) => ({
      ref: blockRef(baseHash, index, markdown),
      ordinalRef: `b${index + 1}`,
      type: blockType(markdown),
      markdown,
    })),
  }
}

export function mutationBase(note: SnapshotNote, content = note.content) {
  return {
    token: `mt1:${hash(`${note.id}\n${note.updatedAt}\n${content}`).slice(0, 32)}`,
    revision: Date.parse(note.updatedAt),
    generatedAt: new Date().toISOString(),
  }
}

export function assertBaseToken(current: string, received: string) {
  if (!received) {
    throw new ApiError(409, 'Base token is required', undefined, 'base_token_required')
  }
  if (received !== current) {
    throw new ApiError(409, 'Base token is stale', undefined, 'stale_base')
  }
}

const blockBreak = /(?:\r?\n){2,}/g

function splitBlocks(markdown: string) {
  return markdown.trim() ? markdown.split(blockBreak) : []
}

function blockType(markdown: string) {
  if (/^#{1,6}\s/.test(markdown)) return 'heading'
  if (/^```/.test(markdown)) return 'code'
  if (/^\s*([-*+]|\d+\.)\s/m.test(markdown)) return 'list'
  return 'paragraph'
}

function blockRef(baseHash: string, index: number, markdown: string) {
  return `blk_${baseHash}_${index}_${hash(markdown).slice(0, 12)}`
}

function hash(value: string) {
  return createHash('sha256').update(value).digest('base64url')
}

type Snapshot = ReturnType<typeof snapshotForNote>
type BlockInput = { ref?: string; markdown: string }
type Block = BlockInput & { before: string }
type Find = Extract<AgentEditOperation, { oldText: string }>

function parts(markdown: string, blocks: BlockInput[]): Block[] {
  const gaps = markdown.match(blockBreak) ?? []
  return blocks.map(({ ref, markdown }, index) => ({ ref, markdown, before: gaps[index - 1] ?? '' }))
}

function offset(blocks: Block[], index: number) {
  let start = 0
  for (let i = 0; i < index; i++) start += blocks[i].markdown.length + blocks[i + 1].before.length
  return start
}

function rejectUnknownRef(snapshot: Snapshot, ref: string): never {
  // Both hashes use base64url, so underscores are not delimiters within either hash.
  const match = /^blk_([A-Za-z0-9_-]{32})_\d+_[A-Za-z0-9_-]{12}$/.exec(ref)
  if (match && 'mt1:' + match[1] !== snapshot.mutationBase.token) {
    throw new ApiError(409, 'Block ref is stale', undefined, 'stale_block_ref')
  }
  throw new ApiError(400, 'Invalid block ref', undefined, 'invalid_ref')
}

function commentScope(note: SnapshotNote, content: string, ref?: string | null) {
  if (!ref) return { from: 0, text: content }
  const snapshot = snapshotForNote(note, content)
  const index = snapshot.blocks.findIndex(block => block.ref === ref || block.ordinalRef === ref)
  if (index === -1) rejectUnknownRef(snapshot, ref)
  return { from: offset(parts(content, snapshot.blocks), index), text: snapshot.blocks[index].markdown }
}

export function commentRange(
  note: SnapshotNote,
  content: string,
  { blockRef, quote, prefix, suffix }: Extract<AgentOperation, { type: 'comment.add' }>['anchor'],
) {
  if (!quote) throw new ApiError(400, 'Anchor quote is required', undefined, 'bad_request')
  const { from, text } = commentScope(note, content, blockRef)
  let match: { from: number; to: number } | undefined
  // Move one character at a time so overlapping occurrences count as ambiguous too.
  for (let index = text.indexOf(quote); index !== -1; index = text.indexOf(quote, index + 1)) {
    const end = index + quote.length
    if (prefix && !text.endsWith(prefix, index)) continue
    if (suffix && !text.startsWith(suffix, end)) continue
    if (match) throw new ApiError(409, 'Anchor matched more than one target', undefined, 'ambiguous_match')
    match = { from: from + index, to: from + end }
  }
  if (!match) throw new ApiError(404, 'Anchor not found', undefined, 'anchor_not_found')
  return match
}

function replace(value: string, { oldText, newText, occurrence }: Find) {
  if (!oldText) throw new ApiError(400, 'Find text is required', undefined, 'bad_request')
  const matches: number[] = []
  let cursor = 0
  let content = ''
  do {
    const index = value.indexOf(oldText, cursor)
    if (index < 0) break
    matches.push(index)
    content += value.slice(cursor, index) + newText
    cursor = index + oldText.length
  } while (occurrence === 'all')
  if (!matches.length) throw new ApiError(404, 'Anchor not found', undefined, 'anchor_not_found')
  const selection = { anchor: matches[0], head: content.length }
  return { content: content + value.slice(cursor), selection, matches }
}

// A document replacement can change block boundaries. Only carry references
// across unchanged spans at their mapped positions, even with duplicate text.
function remap(blocks: Block[], change: ReturnType<typeof replace>, op: Find) {
  const preserved = new Map<number, Block>()
  let cursor = 0
  let match = 0
  for (const block of blocks) {
    cursor += block.before.length
    while (match < change.matches.length && change.matches[match] + op.oldText.length <= cursor) match++
    if (match === change.matches.length || change.matches[match] >= cursor + block.markdown.length) {
      preserved.set(cursor + match * (op.newText.length - op.oldText.length), block)
    }
    cursor += block.markdown.length
  }
  const next = parts(change.content, splitBlocks(change.content).map(markdown => ({ markdown })))
  cursor = 0
  for (const block of next) {
    cursor += block.before.length
    const prior = preserved.get(cursor)
    if (prior?.markdown === block.markdown) block.ref = prior.ref
    cursor += block.markdown.length
  }
  return next
}

export function editSnapshot(snapshot: Snapshot, operations: AgentEditOperation[]) {
  const refs = new Set(snapshot.blocks.map(block => block.ref))
  let content = snapshot.markdown
  let blocks = parts(content, snapshot.blocks)
  let selection: AgentEditSelection | null = null
  const separator = content.match(/\r?\n/)?.[0].repeat(2) ?? '\n\n'

  function indexOf(ref: string) {
    if (!refs.has(ref)) rejectUnknownRef(snapshot, ref)
    const index = blocks.findIndex(block => block.ref === ref)
    if (index === -1) throw new ApiError(409, 'Block ref is stale', undefined, 'stale_block_ref')
    return index
  }

  function splice(index: number, count: number, input: BlockInput[]) {
    const before = blocks[index]?.before ?? separator
    const inserted = input.map(({ markdown }, i) => ({ markdown, before: i ? separator : before }))
    const start = index < blocks.length ? offset(blocks, index) : content.length
    // Inserting before a block keeps its existing gap before the first inserted block.
    if (count === 0 && blocks[index]) blocks[index].before = separator
    blocks = [...blocks.slice(0, index), ...inserted, ...blocks.slice(index + count)]
    if (blocks.length) blocks[0].before = ''
    if (!inserted.length) return { anchor: start, head: start }
    const last = index + inserted.length - 1
    return { anchor: offset(blocks, index), head: offset(blocks, last) + blocks[last].markdown.length }
  }

  function changeBlock(op: Exclude<AgentEditOperation, { op: 'find_replace_in_doc' }>) {
    if (op.op === 'replace_range') {
      const start = indexOf(op.fromRef)
      const end = indexOf(op.toRef)
      if (end < start) throw new ApiError(400, 'Invalid block range', undefined, 'invalid_ref')
      return splice(start, end - start + 1, op.blocks)
    }
    if (op.op === 'insert_before' || op.op === 'insert_after') {
      if (!op.ref) {
        if (blocks.length) throw new ApiError(400, 'Block ref required for non-empty note', undefined, 'precise_ref_required')
        return splice(0, 0, op.blocks)
      }
      return splice(indexOf(op.ref) + Number(op.op === 'insert_after'), 0, op.blocks)
    }
    const index = indexOf(op.ref)
    if (op.op === 'delete_block') return splice(index, 1, [])
    const block = blocks[index]
    const from = offset(blocks, index)
    if (op.op === 'replace_block') {
      block.markdown = op.block.markdown
      return { anchor: from, head: from + block.markdown.length }
    }
    const change = replace(block.markdown, op)
    block.markdown = change.content
    return { anchor: from + change.selection.anchor, head: from + change.selection.head }
  }

  for (const op of operations) {
    const length = content.length
    let span: AgentEditSelection
    if (op.op === 'find_replace_in_doc') {
      const change = replace(content, op)
      blocks = remap(blocks, change, op)
      content = change.content
      span = change.selection
    } else {
      span = changeBlock(op)
      content = blocks.map(block => block.before + block.markdown).join('')
    }
    selection = extendSelection(selection, span, content.length, content.length - length)
  }
  return { content, selection }
}

// A later edit before the selected range moves its far edge.
function extendSelection(previous: AgentEditSelection | null, span: AgentEditSelection, length: number, delta: number) {
  const priorEnd = previous && previous.head > span.anchor ? previous.head + delta : 0
  return {
    anchor: Math.min(length, previous?.anchor ?? span.anchor, span.anchor),
    head: Math.min(length, Math.max(priorEnd, span.head)),
  }
}
