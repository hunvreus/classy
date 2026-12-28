export const headingBatchSize = 24
export const headingLimit = 12

// Encode path segments before adding any fragment or wikilink alias.
export function encodeMarkdownHref(path: string) {
  return path.split('/').map(segment => encodeURIComponent(segment)
    .replaceAll('(', '%28').replaceAll(')', '%29')).join('/')
}

export function encodeWikilinkTarget(path: string) {
  return path.split('/').map(segment => encodeURIComponent(segment)
    .replaceAll('%20', ' ').replaceAll('%2C', ',').replaceAll('%3B', ';')).join('/')
}

// Older generated filenames could begin with a literal pipe, e.g. a table
// header. Only recover the final separator if the first leaves no filename.
// With a complete destination, further pipes belong to the alias.
export function wikilinkSeparator(value: string) {
  const first = value.indexOf('|')
  if (first < 0) return -1
  const prefix = value.slice(0, first)
  const missingName = !prefix || (prefix.endsWith('/') && !prefix.includes('#') && !prefix.includes('//'))
  return missingName ? value.lastIndexOf('|') : first
}

export function splitWikilink(value: string) {
  const separator = wikilinkSeparator(value)
  if (separator < 0) return { target: value, alias: undefined }
  return { target: value.slice(0, separator), alias: value.slice(separator + 1) }
}

// A malformed percent escape in imported Markdown must not stop a rebuild.
export function decodeLinkPath(path: string) {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}
