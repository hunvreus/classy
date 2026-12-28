import type { Property, PropertyType } from './property-values'

export type PropertyHints = Map<string, PropertyType>
const scalarTypes: PropertyType[] = ['text', 'date', 'datetime-local', 'number', 'file', 'image', 'url']

function key(document: string) {
  return 'classy:property-types:' + document
}

export function loadHints(document?: string): PropertyHints {
  const hints: PropertyHints = new Map()
  if (!document) return hints
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(key(document)) ?? '[]')
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && scalarTypes.includes(entry[1])) {
          hints.set(entry[0], entry[1])
        }
      }
    }
  } catch { /* Storage may be disabled. */ }
  return hints
}

export function saveHints(document: string | undefined, hints: PropertyHints) {
  if (!document) return
  try {
    if (hints.size) localStorage.setItem(key(document), JSON.stringify([...hints]))
    else localStorage.removeItem(key(document))
  } catch { /* Keep using the in-memory hints. */ }
}

export function localPropertyKey(path?: string) {
  return path ? 'local:' + path : undefined
}

export function moveLocalHints(from?: string, to?: string) {
  if (!from || !to || from === to) return
  const previous = localPropertyKey(from)
  saveHints(localPropertyKey(to), loadHints(previous))
  saveHints(previous, new Map())
}

// A hint only resolves ambiguity. YAML numbers, booleans and collections are authoritative.
export function compatibleHint(row: Property, hint?: PropertyType) {
  if (!hint || !scalarTypes.includes(hint)) return
  if (row.type === hint || (row.type === 'text' && row.value === '')) return hint
  if (row.type === 'url' && (hint === 'file' || hint === 'image')) return hint
  if (hint === 'file' && row.type === 'image') return hint
}
