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
