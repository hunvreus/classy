import { dayOf } from '@/lib/calendar-date'
import { fileTypeForExtension } from '@/lib/workspace/file-types'
import { isMap, isScalar, isSeq, parseDocument, stringify, visit } from 'yaml'

export type PropertyType = 'text' | 'number' | 'date' | 'datetime-local' | 'checkbox' | 'list' | 'tags' | 'image' | 'file' | 'url'
type PropertySpan = {
  name: string
  raw: string
  from: number
  keyEnd: number
  start: number
  end: number
  to: number
}
export type EditableProperty = PropertySpan & { type: PropertyType; value: string | string[]; blockIndent?: string }
export type Property = EditableProperty | (PropertySpan & { type: 'yaml'; value?: never })

export function listType(name: string) {
  return name === 'tags' ? 'tags' : 'list'
}

export function referenceType(value: string) {
  if (/[\r\n]/.test(value)) return
  if (/^(?:https?:|[a-z][a-z0-9+.-]*:\/\/)/i.test(value)) {
    return /^https?:\/\//i.test(value) && URL.canParse(value) ? 'url' : undefined
  }
  const ext = value.match(/\.([a-z0-9]+)$/i)?.[1]
  const kind = ext && fileTypeForExtension(ext.toLowerCase())?.kind
  if (kind) return kind === 'image' ? 'image' : 'file'
  if (/^\.{0,2}\/[^/].*/.test(value) && !value.endsWith('/')) return 'file'
}

function scalarType(value: unknown, style?: string): PropertyType {
  if (typeof value === 'boolean') return 'checkbox'
  if (typeof value === 'number' || typeof value === 'bigint') return 'number'
  if (typeof value !== 'string') return 'text'
  if (style === 'QUOTE_SINGLE') return referenceType(value) ?? 'text'
  if (style !== 'PLAIN') return 'text'
  if (dayOf(value)) return 'date'
  if (/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(value) && dayOf(value.slice(0, 10))) return 'datetime-local'
  return referenceType(value) ?? 'text'
}

// Keep source offsets. Never round-trip the whole header or expand aliases.
export function readProperties(source: string): Property[] | null {
  if (source.length > 65536) return null
  try {
    const parsed = parseDocument(source, { intAsBigInt: true })
    const map = parsed.contents
    if (parsed.errors.length || parsed.warnings.length) return null
    if (map === null) return []
    if (!isMap(map) || map.flow) return null
    // References between rows cannot safely be edited independently.
    let unsupported = false
    visit(parsed, {
      Alias() { unsupported = true; return visit.BREAK },
      Node(_, node) {
        if (node.anchor || node.tag) { unsupported = true; return visit.BREAK }
      },
    })
    if (unsupported) return null
    const rows: Property[] = []
    for (const { key, value } of map.items) {
      if (!isScalar(key) || typeof key.value !== 'string' || !key.range || key.tag || key.anchor ||
          (!isScalar(value) && !isSeq(value) && !isMap(value)) || !value.range || value.tag || value.anchor) return null
      const [from, keyEnd] = key.range
      if (from && source[from - 1] !== '\n') return null
      const [start, last] = value.range
      const end = last - (source.slice(start, last).match(/\r?\n$/)?.[0].length ?? 0)
      const lineEnd = source.indexOf('\n', end)
      let to = lineEnd < 0 ? source.length : lineEnd + 1
      // Indented comments belong to the preceding value when moving rows.
      while (to < source.length && /^[ \t]+#/.test(source.slice(to))) {
        const next = source.indexOf('\n', to)
        to = next < 0 ? source.length : next + 1
      }
      const lineStart = source.lastIndexOf('\n', start - 1) + 1
      const indent = lineStart > keyEnd ? source.slice(lineStart, start) : ''
      const raw = source.slice(start, end).replaceAll('\r\n', '\n')
      const span = { raw, from, keyEnd, start, end, to, name: key.value }
      // Only the standalone preview drops the parent key's indentation.
      const preview = () => rows.push({ ...span, type: 'yaml', raw: raw.replaceAll('\n' + indent, '\n') })
      // Single-line inputs strip newlines even when the user only tabs through.
      if (/[\r\n]/.test(key.value) || (isScalar(value) &&
          (typeof value.value === 'number' || typeof value.value === 'bigint') && !Number.isFinite(Number(value.value)))) {
        preview()
      } else if (isSeq(value) || isMap(value)) {
        const items = isSeq(value) && !value.commentBefore && (!value.comment || value.flow)
          ? value.items.map(item => isScalar(item) && typeof item.value === 'string' && !item.tag &&
            !item.anchor && !item.comment && !item.commentBefore && !item.value.includes('\n') ? item.value : null)
          : null
        if (items && items.every(item => item !== null) && /^ *$/.test(indent)) {
          rows.push({ ...span, type: listType(key.value), value: items, blockIndent: value.flow ? undefined : indent })
        } else {
          preview()
        }
      } else {
        // Replacing a block header would also remove its inline comment.
        if (String(value.value).includes('\r') ||
            (value.type === 'BLOCK_FOLDED' || value.type === 'BLOCK_LITERAL') && value.comment) {
          preview()
          continue
        }
        const type = scalarType(value.value, value.type)
        rows.push({ ...span, type, value: type === 'number' ? raw : String(value.value ?? '') })
      }
    }
    return rows
  } catch {
    return null
  }
}

export function yamlText(value: string) {
  // Keep line breaks, including trailing blank lines, within this scalar.
  if (value.includes('\n')) return JSON.stringify(value)
  const encoded = stringify(value, { lineWidth: 0 }).trimEnd()
  // A block scalar cannot serve as an inline key or precede a trailing comment.
  return encoded.includes('\n') ? JSON.stringify(value) : encoded
}

// Double quotes disambiguate explicit text. Single quotes keep special
// characters in file names without turning a reference into a text field.
export function textProperty(value: string) {
  return referenceType(value) || /^\d{4}-\d\d-\d\d/.test(value) ? JSON.stringify(value) : yamlText(value)
}

// An explicit relative path keeps extensionless files distinct from prose.
export function referenceProperty(path: string) {
  const value = referenceType(path) ? path : './' + path
  const encoded = yamlText(value)
  return encoded === value || /[\r\n]/.test(value) ? encoded : "'" + value.replaceAll("'", "''") + "'"
}

// An edited value must reopen as the same control. The file picker also
// accepts images, which have their own control when read back.
export function validReference(type: PropertyType, value: string) {
  if (!value.trim() || /[\r\n]/.test(value)) return false
  const kind = referenceType(value)
  if (kind === 'url') return true
  if (type === 'file') return !/^https?:/i.test(value) && !value.includes('://') && !value.endsWith('/')
  return kind === type
}

export function validNumber(value: string) {
  return /^(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?|0x[\da-fA-F]+|0o[0-7]+)$/.test(value) && Number.isFinite(Number(value))
}

export type PropertyValue =
  | { type: 'list' | 'tags'; value: string[] }
  | { type: Exclude<PropertyType, 'list' | 'tags'>; value: string }

// Choose the representation at commit time. Another editor may have changed
// indentation or switched a block list to a flow list while we were typing.
export function encodeProperty(change: PropertyValue, row?: EditableProperty): string {
  const { type, value } = change
  if (Array.isArray(value)) {
    if (!value.length || row?.blockIndent === undefined || !Array.isArray(row.value)) return JSON.stringify(value)
    // Split at this sequence's indentation only. Quoted scalars can continue
    // on lines that themselves start with an indented dash.
    const entries = row.raw.split(new RegExp('\n' + row.blockIndent + '(?=-[ \t\n])'))
    // Preserve the spelling of each occurrence, including differently quoted duplicates.
    const originals = new Map<string, string[]>()
    if (entries.length === row.value.length) {
      for (let i = entries.length - 1; i >= 0; i--) {
        const item = row.value[i]
        const matches = originals.get(item) ?? []
        matches.push(entries[i])
        originals.set(item, matches)
      }
    }
    return value.map(item => originals.get(item)?.pop() ?? '- ' + yamlText(item)).join('\n' + row.blockIndent)
  }
  if (!value) return '""'
  if (type === 'text') return textProperty(value)
  if (type === 'file' || type === 'image' || type === 'url') return referenceProperty(value)
  return value
}

export function propertyEdit(source: string, row: EditableProperty, value: string) {
  if (row.blockIndent !== undefined && /^-[ \t\n]/.test(value)) return { from: row.start, to: row.end, insert: value }
  const colon = source.indexOf(':', row.keyEnd) + 1
  const gap = source.slice(colon, row.start)
  if (!gap.trim() && gap.includes('\n')) {
    return { from: colon, to: row.end, insert: ' ' + value }
  }
  const insert = (!gap ? ' ' : '') + value + (source[row.end] === '#' ? ' ' : '')
  return { from: row.start, to: row.end, insert }
}
