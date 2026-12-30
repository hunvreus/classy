import { diffChars } from 'diff'
import type * as Y from 'yjs'

type Edit = { from: number, to: number, insert: string }

function edits(base: string, text: string) {
  const parts = diffChars(base, text, { maxEditLength: 1024 })
  if (!parts) return null
  const result: Edit[] = []
  let pos = 0
  for (const part of parts) {
    if (part.added || part.removed) {
      let edit = result.at(-1)
      if (!edit || edit.to !== pos) {
        edit = { from: pos, to: pos, insert: '' }
        result.push(edit)
      }
      if (part.added) edit.insert += part.value
      else edit.to += part.value.length
    }
    if (!part.added) pos += part.value.length
  }
  return result
}

export function reconcile(base: string, head: string, local: string) {
  if (local === head || local === base) return head
  if (head === base) return local
  const remote = edits(base, head)
  const incoming = edits(base, local)
  if (!remote || !incoming) return null
  const changes = [...remote]
  for (const edit of incoming) {
    if (remote.some(other => other.from === edit.from && other.to === edit.to && other.insert === edit.insert)) continue
    if (remote.some(other => other.from <= edit.to && edit.from <= other.to)) return null
    changes.push(edit)
  }
  let merged = base
  for (const change of changes.sort((a, b) => b.from - a.from)) {
    merged = merged.slice(0, change.from) + change.insert + merged.slice(change.to)
  }
  return merged
}

export function replacementEdits(before: string, value: string) {
  if (before === value) return []
  return edits(before, value) ?? [{ from: 0, to: before.length, insert: value }]
}

export function patchText(target: Y.Text, value: string) {
  const changes = replacementEdits(target.toString(), value)
  if (!changes.length) return
  target.doc!.transact(() => {
    for (const { from, to, insert } of changes.reverse()) {
      if (to > from) target.delete(from, to - from)
      if (insert) target.insert(from, insert)
    }
  })
}
