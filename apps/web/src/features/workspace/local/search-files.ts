import type { Disk, Entry } from './files'

export type LocalMatch = { entry: Entry; parents: Entry[]; content?: boolean }
type Result = { items: LocalMatch[]; incomplete: boolean; busy: boolean }

// Traverse only through the same opaque folder handles the sidebar uses. Keep at most one
// listing in flight so closing Search never queues a walk ahead of an open or save.
export async function findInFolders(
  disk: Pick<Disk, 'children'> & Partial<Pick<Disk, 'textMatches'>>,
  roots: Entry[],
  term: string,
  signal: AbortSignal,
  report: (result: Result) => void,
) {
  const folders = roots.filter(item => item.folder).map(item => [item])
  const items: LocalMatch[] = []
  const seen = new Set<string>()
  const candidates: LocalMatch[] = []
  function consider(entry: Entry, parents: Entry[]) {
    if (!entry.folder && /\.(md|markdown|mdown|txt)$/i.test(entry.name) && !entry.name.toLowerCase().includes(term)) {
      candidates.push({ entry, parents, content: true })
    }
  }
  for (const entry of roots) consider(entry, [])
  let incomplete = false
  for (const parents of folders) {
    const folder = parents[parents.length - 1]
    if (signal.aborted || items.length >= 50) break
    if (seen.has(folder.id)) continue
    seen.add(folder.id)
    let contents: Entry[] | null
    try {
      contents = await disk.children(folder.id)
    } catch {
      incomplete = true
      continue
    }
    if (signal.aborted || !contents) continue
    const previous = items.length
    for (const entry of contents) {
      consider(entry, parents)
      if (entry.name.toLowerCase().includes(term)) items.push({ entry, parents })
      if (items.length >= 50) break
      if (entry.folder) folders.push([...parents, entry])
    }
    if (items.length !== previous) report({ items: [...items], incomplete, busy: true })
  }
  // Name hits come first. Batch native reads so cancellation never queues a full tree.
  if (disk.textMatches) {
    for (let i = 0; i < candidates.length && items.length < 50; i += 12) {
      if (signal.aborted) return
      const batch = candidates.slice(i, i + 12)
      try {
        const { hits, incomplete: partial } = await disk.textMatches(batch.map(match => match.entry.id), term)
        if (signal.aborted) return
        incomplete ||= partial
        const matches = batch.filter(match => hits.includes(match.entry.id))
        if (matches.length) {
          items.push(...matches.slice(0, 50 - items.length))
          report({ items: [...items], incomplete, busy: true })
        }
      } catch { incomplete = true }
    }
  }
  if (!signal.aborted) report({ items, incomplete, busy: false })
}
