import { encodeProperty, propertyEdit, yamlText, type EditableProperty, type Property, type PropertyValue } from './property-values'

export type PropertyHeader = { start: number; source: string; offset: number; length: number }
export type PropertyPatch = { from: number; to: number; insert: string }

// The snapshot includes both fences. An unchanged prefix alone cannot authorize
// removal of the header or insertion of a new one.
export function matchesHeader(base: PropertyHeader, current?: PropertyHeader) {
  return current ? base.start === current.start && base.length === current.length && base.offset === current.offset && base.source === current.source
    : base.length === 0
}

// Only this module translates YAML-relative spans to document offsets.
export function propertyEdits({ start, offset, source, length }: PropertyHeader) {
  function patch(from: number, to: number, insert: string): PropertyPatch {
    return { from: offset + from, to: offset + to, insert }
  }
  function append(name: string, encoded: string) {
    const item = yamlText(name) + ': ' + encoded + '\n'
    return patch(source.length, source.length, length ? item : '---\n' + item + '---\n')
  }
  return {
    create(name: string, value: PropertyValue) {
      return append(name, encodeProperty(value))
    },
    restore(name: string, row: EditableProperty) {
      // Recreate only the original value. Never restore neighboring keys or comments.
      const value = Array.isArray(row.value) ? JSON.stringify(row.value) : row.raw
      return append(name, value)
    },
    rename(row: EditableProperty, name: string) {
      return patch(row.from, row.keyEnd, yamlText(name))
    },
    update(row: EditableProperty, value: PropertyValue) {
      const edit = propertyEdit(source, row, encodeProperty(value, row))
      if (source.slice(edit.from, edit.to) === edit.insert) return
      return patch(edit.from, edit.to, edit.insert)
    },
    remove(row: EditableProperty) {
      const rest = source.slice(0, row.from) + source.slice(row.to)
      if (!rest.trim()) return { from: start, to: length, insert: '' }
      return patch(row.from, row.to, '')
    },
    move(row: Property, target: Property) {
      const item = source.slice(row.from, row.to)
      return target.from < row.from
        ? patch(target.from, row.to, item + source.slice(target.from, row.from))
        : patch(row.from, target.to, source.slice(row.to, target.to) + item)
    },
  }
}
