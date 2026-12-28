// Both the history viewer and version attribution must align repeated lines
// the same way. A change describes two half-open ranges between matches.
type Change = { beforeStart: number; beforeEnd: number; afterStart: number; afterEnd: number }

const MAX_CELLS = 8_000_000

export function lineChanges(before: string[], after: string[]) {
  let start = 0
  while (start < before.length && before[start] === after[start]) start++
  const left = before.length - start
  const right = after.length - start
  if (!left && !right) return { exact: true, changes: [] }

  // A common suffix bounds the number of insertions and deletions. Cutting
  // it off would change which copy of a repeated line gets the attribution.
  let suffix = 0
  while (suffix < left && suffix < right && before.at(-suffix - 1) === after.at(-suffix - 1)) suffix++
  const middle = {
    beforeStart: start, beforeEnd: before.length - suffix,
    afterStart: start, afterEnd: after.length - suffix,
  }
  if (!left || !right) return { exact: true, changes: [middle] }

  // Any alignment with at least M matches stays within left-M deletions
  // and right-M insertions of the diagonal. If we narrow this band to fit
  // the work budget, verify that we actually found at least M matches.
  const maxWidth = Math.min(8192, Math.floor(MAX_CELLS / left))
  const minimum = Math.max(suffix, Math.ceil((left + right + 1 - maxWidth) / 2))
  if (minimum > Math.min(left, right)) return { exact: false, changes: [middle] }
  const deletions = left - minimum
  const insertions = right - minimum
  const width = deletions + insertions + 1
  const remove = new Uint8Array(Math.ceil(left * width / 8))
  let next = new Uint32Array(width + 2)
  let row = new Uint32Array(width + 2)
  for (let i = left - 1; i >= 0; i--) {
    row.fill(0)
    const first = Math.max(0, i - deletions)
    for (let j = Math.min(right - 1, i + insertions); j >= first; j--) {
      const k = j - i + deletions + 1
      if (before[start + i] === after[start + j]) {
        row[k] = next[k] + 1
      } else if (next[k - 1] >= row[k + 1]) {
        row[k] = next[k - 1]
        const bit = i * width + k - 1
        remove[bit >>> 3] |= 1 << (bit & 7)
      } else {
        row[k] = row[k + 1]
      }
    }
    const swap = next
    next = row
    row = swap
  }
  if (next[deletions + 1] < minimum) return { exact: false, changes: [middle] }

  const changes: Change[] = []
  let i = start
  let j = start
  while (i < before.length || j < after.length) {
    if (before[i] === after[j]) {
      i++
      j++
      continue
    }
    const beforeStart = i
    const afterStart = j
    do {
      const bit = (i - start) * width + j - i + deletions
      if (j === after.length || (i < before.length && (remove[bit >>> 3] & (1 << (bit & 7))))) i++
      else j++
    } while (before[i] !== after[j])
    changes.push({ beforeStart, afterStart, beforeEnd: i, afterEnd: j })
  }
  return { exact: true, changes }
}
