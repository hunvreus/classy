import type { Input } from '@lezer/common'

// A lone divider must not make YAML consume the entire note. Read only the
// opening lines unless the note actually starts with a potential header.
export function frontmatter(input: Pick<Input, 'length' | 'read'>) {
  const opener = /^\uFEFF?---\r?\n/.exec(input.read(0, Math.min(input.length, 6)))?.[0]
  if (!opener) return
  for (let size = 1024; ; size *= 2) {
    const header = input.read(opener.length, Math.min(input.length, size))
    const end = /^---\r?(?:\n|$)/m.exec(header)
    const full = size >= input.length
    if (end && (full || end.index + end[0].length < header.length)) {
      const source = header.slice(0, end.index)
      // Preserve prose between two horizontal rules.
      if (!/^(?:[^\s#][^\n]*?:(?:\s|$)|- |[\[{])/m.test(source) &&
          !source.split('\n').every(line => /^\s*(?:#|$)/.test(line))) return
      return {
        from: Number(opener.startsWith('\uFEFF')),
        source,
        to: opener.length + end.index + end[0].length,
      }
    }
    if (full) return
  }
}
