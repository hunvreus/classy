import type { Rewrite } from './invalidation'

// A request can be retried after its update reached Y.Text but before a
// durable checkpoint was acknowledged. Flush again, without inserting twice.
export function prepareRewrite(current: string, input: Pick<Rewrite, 'expectedContent' | 'replacements'>) {
  const before = input.expectedContent ?? current
  const edits = input.replacements.slice().sort((a, b) => b.from - a.from)
  let end = before.length
  for (const { from, to, oldText } of edits) {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from ||
        to > end || before.slice(from, to) !== oldText) return null
    end = from
  }
  if (before === current) return edits
  let after = before
  for (const { from, to, newText } of edits) {
    after = after.slice(0, from) + newText + after.slice(to)
  }
  return current === after ? [] : null
}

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
