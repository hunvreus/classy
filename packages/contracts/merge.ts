import { diffChars, diffWordsWithSpace } from 'diff'
import type * as Y from 'yjs'

type Edit = { from: number, to: number, insert: string }

// Y.Text uses UTF-16 offsets but will replace a split surrogate with U+FFFD.
// Keep the replacement and attribution boundaries on complete code points.
function splitsPair(text: string, at: number) {
  const left = text.charCodeAt(at - 1), right = text.charCodeAt(at)
  return left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff
}

export function toTextReplacement(before: string, after: string) {
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  if (splitsPair(before, start) || splitsPair(after, start)) start--
  let end = before.length
  let next = after.length
  while (end > start && next > start && before[end - 1] === after[next - 1]) { end--; next-- }
  if (splitsPair(before, end) || splitsPair(after, next)) { end++; next++ }
  return { from: start, to: end, oldText: before.slice(start, end), newText: after.slice(start, next) }
}

function edits(base: string, text: string, unit: 'character' | 'word' = 'character') {
  const options = { maxEditLength: 1024 }
  const parts = unit === 'word' ? diffWordsWithSpace(base, text, options) : diffChars(base, text, options)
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
  const span = toTextReplacement(before, value)
  if (!span.oldText || !span.newText) return [{ from: span.from, to: span.to, insert: span.newText }]
  const precise = edits(before, value)
  if (precise) return precise

  // Preserve Yjs anchors on unchanged text even when the character diff
  // exceeds its budget. Coarser edits are only safe for a known replacement.
  const words = edits(before, value, 'word')
  if (!words) return [{ from: span.from, to: span.to, insert: span.newText }]
  return words.map(({ from, to, insert }) => {
    const change = toTextReplacement(before.slice(from, to), insert)
    return { from: from + change.from, to: from + change.to, insert: change.newText }
  })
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
