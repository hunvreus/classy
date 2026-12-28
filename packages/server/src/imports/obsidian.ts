import { decodeLinkPath, encodeMarkdownHref, encodeWikilinkTarget } from '@classy/contracts/link-target'
import { parseRefs } from '@/server/refs/parse'
import type { ImportWarning } from '@classy/contracts/imports'
import { basename, dirname, extname, posix } from 'node:path'
import JSZip from 'jszip'

import { fileTypeForExtension } from '@/lib/workspace/file-types'
import { sanitizeEntryName } from '@/lib/workspace/names'
import { sanitizeFileName } from '@/server/files/names'

export type ObsidianImportOptions = {
  includeAttachments: boolean
  rewriteLinks: boolean
  rootPath?: string
}

export type ObsidianImportPlan = {
  attachments: Array<ObsidianAttachmentEntry>
  linksRewritten: number
  notes: Array<ObsidianNoteEntry>
  warnings: ImportWarning[]
}

type ObsidianNoteEntry = {
  content: string
  name: string
  normalizedPath: string
  parentPath: string
  path: string
}

export type ObsidianAttachmentEntry = {
  bytes: Buffer
  mimeType: string
  name: string
  normalizedPath: string
  parentPath: string
  path: string
}

const MAX_ZIP_BYTES = 100 * 1024 * 1024
const MAX_UNCOMPRESSED_BYTES = 500 * 1024 * 1024
const MAX_ENTRIES = 10_000
const IGNORED_SEGMENTS = new Set(['.obsidian', '.trash', '.git', '__MACOSX'])
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown', '.mdown', '.mkdn', '.mkd', '.mdwn'])

export async function buildObsidianImportPlan(zipBytes: Buffer, options: ObsidianImportOptions): Promise<ObsidianImportPlan> {
  if (zipBytes.byteLength > MAX_ZIP_BYTES) {
    throw new Error('Import zip is too large')
  }

  const archive = await JSZip.loadAsync(zipBytes)
  const files = Object.values(archive.files).filter((entry) => !entry.dir)
  if (files.length > MAX_ENTRIES) {
    throw new Error('Import zip has too many files')
  }

  const notes: Array<ObsidianNoteEntry> = []
  const attachments: Array<ObsidianAttachmentEntry> = []
  const warnings: ImportWarning[] = []
  const seenPaths = new Set<string>()
  let uncompressedBytes = 0

  for (const file of files) {
    const path = normalizeZipPath(file.name)
    if (!path || shouldIgnorePath(path)) {
      continue
    }

    const extension = extname(path).toLowerCase()
    const normalizedPath = normalizeLookupPath(path)
    if (seenPaths.has(normalizedPath)) {
      warnings.push({ path, code: 'duplicate_path', message: 'Duplicate normalized path skipped' })
      continue
    }
    seenPaths.add(normalizedPath)
    if (MARKDOWN_EXTENSIONS.has(extension)) {
      const content = (await readEntry(file, uncompressedBytes)).toString('utf8')
      uncompressedBytes += Buffer.byteLength(content, 'utf8')
      assertUncompressedSize(uncompressedBytes)
      notes.push({
        content,
        name: sanitizeEntryName(basename(path, extname(path)), 'Untitled'),
        normalizedPath,
        parentPath: normalizeParentPath(dirname(path)),
        path,
      })
      continue
    }

    if (!options.includeAttachments) {
      warnings.push({ path, code: 'attachments_disabled', message: 'Attachment skipped because attachments are disabled' })
      continue
    }

    const attachmentExtension = extension.slice(1)
    const fileType = attachmentExtension ? fileTypeForExtension(attachmentExtension) : null
    if (!fileType) {
      warnings.push({ path, code: 'unsupported_type', message: 'Unsupported attachment type skipped' })
      continue
    }

    const bytes = await readEntry(file, uncompressedBytes)
    uncompressedBytes += bytes.byteLength
    assertUncompressedSize(uncompressedBytes)
    attachments.push({
      bytes,
      mimeType: fileType.mimeType,
      name: sanitizeFileName(basename(path)),
      normalizedPath,
      parentPath: normalizeParentPath(dirname(path)),
      path,
    })
  }

  const plan = { attachments, linksRewritten: 0, notes, warnings }
  return options.rewriteLinks
    ? rewriteObsidianImportLinks(plan, new Map(), options.rootPath ?? '')
    : plan
}

export function rewriteObsidianImportLinks(
  plan: ObsidianImportPlan,
  targetPaths: ReadonlyMap<string, string>,
  rootPath = '',
): ObsidianImportPlan {
  const noteByPath = new Map(plan.notes.map((note) => [dropMarkdownExtension(note.normalizedPath), note]))
  const fileByPath = new Map(plan.attachments.map((file) => [file.normalizedPath, file]))
  const notesByTitle = new Map<string, Array<ObsidianNoteEntry>>()
  const filesByName = new Map<string, Array<ObsidianAttachmentEntry>>()

  for (const note of plan.notes) {
    pushMap(notesByTitle, normalizeLookupPath(note.name), note)
  }
  for (const file of plan.attachments) {
    pushMap(filesByName, normalizeLookupPath(file.name), file)
  }

  let linksRewritten = 0
  const notes = plan.notes.map((note) => {
    const rewritten = rewriteNoteContent(note, {
      filesByName,
      fileByPath,
      noteByPath,
      notesByTitle,
      rootPath,
      targetPaths,
      warnings: plan.warnings,
    })
    if (rewritten.linksRewritten > 0) {
      linksRewritten += rewritten.linksRewritten
    }
    return {
      ...note,
      content: rewritten.content,
    }
  })

  return {
    ...plan,
    linksRewritten,
    notes,
  }
}

function rewriteNoteContent(
  note: ObsidianNoteEntry,
  context: {
    filesByName: Map<string, Array<ObsidianAttachmentEntry>>
    fileByPath: Map<string, ObsidianAttachmentEntry>
    noteByPath: Map<string, ObsidianNoteEntry>
    notesByTitle: Map<string, Array<ObsidianNoteEntry>>
    rootPath: string
    targetPaths: ReadonlyMap<string, string>
    warnings: ImportWarning[]
  },
) {
  let linksRewritten = 0
  const parts: string[] = []
  let start = 0
  for (const ref of parseRefs(note.content)) {
    if (isExternalHref(ref.rawHref) || ref.rawHref.startsWith('//')) continue
    const target = decodeLinkPath(ref.rawHref)
    const resolved = ref.wiki
      ? resolveObsidianTarget(target, note.parentPath, context)
      : resolvePathTarget(target, note.parentPath, context)
    if (!resolved || resolved.kind === 'ambiguous') {
      if (ref.wiki) {
        const code = resolved ? 'ambiguous_link' : 'unresolved_link'
        const message = (resolved ? 'Ambiguous' : 'Unresolved') + ' wikilink: ' + target
        context.warnings.push({ path: note.path, code, message })
      }
      continue
    }
    const path = targetPath(resolved.entry, resolved.kind, context)
    parts.push(note.content.slice(start, ref.anchorStart), ref.wiki ? encodeWikilinkTarget(path) : encodeMarkdownHref(path))
    start = ref.anchorEnd
    linksRewritten++
  }
  parts.push(note.content.slice(start))
  const content = parts.join('')
  return { content, linksRewritten }
}

function resolveObsidianTarget(
  target: string,
  sourceParent: string,
  context: {
    filesByName: Map<string, Array<ObsidianAttachmentEntry>>
    fileByPath: Map<string, ObsidianAttachmentEntry>
    noteByPath: Map<string, ObsidianNoteEntry>
    notesByTitle: Map<string, Array<ObsidianNoteEntry>>
  },
): { kind: 'note'; entry: ObsidianNoteEntry } | { kind: 'file'; entry: ObsidianAttachmentEntry } | { kind: 'ambiguous' } | null {
  const pathMatch = resolvePathTarget(target, sourceParent, context)
  if (pathMatch) {
    return pathMatch
  }

  const noteMatches = context.notesByTitle.get(normalizeLookupPath(target)) ?? []
  const fileMatches = context.filesByName.get(normalizeLookupPath(target)) ?? []
  const matches = [...noteMatches.map((entry) => ({ kind: 'note' as const, entry })), ...fileMatches.map((entry) => ({ kind: 'file' as const, entry }))]
  if (matches.length === 1) {
    return matches[0]
  }
  if (matches.length > 1) {
    return { kind: 'ambiguous' }
  }
  return null
}

function resolvePathTarget(
  target: string,
  sourceParent: string,
  context: {
    fileByPath: Map<string, ObsidianAttachmentEntry>
    noteByPath: Map<string, ObsidianNoteEntry>
  },
) {
  const candidates = candidatePaths(target, sourceParent)
  for (const candidate of candidates) {
    const file = context.fileByPath.get(candidate)
    if (file) {
      return { kind: 'file' as const, entry: file }
    }
    const note = context.noteByPath.get(dropMarkdownExtension(candidate))
    if (note) {
      return { kind: 'note' as const, entry: note }
    }
  }
  return null
}

function candidatePaths(target: string, sourceParent: string) {
  const root = normalizeLookupPath(target)
  if (target.startsWith('/')) return [root]
  const sibling = normalizeLookupPath(posix.join(sourceParent, target))
  return sibling === root ? [root] : [sibling, root]
}

function targetPath(
  entry: ObsidianNoteEntry | ObsidianAttachmentEntry,
  kind: 'note' | 'file',
  context: { rootPath: string; targetPaths: ReadonlyMap<string, string> },
) {
  const allocated = context.targetPaths.get(entry.normalizedPath)
  if (allocated) {
    return allocated
  }
  const path = kind === 'note' ? dropMarkdownExtension(entry.path) : entry.path
  return joinImportPath(context.rootPath, path)
}

function joinImportPath(rootPath: string, childPath: string) {
  return [rootPath, childPath].filter(Boolean).join('/')
}

function dropMarkdownExtension(value: string) {
  const extension = extname(value).toLowerCase()
  return MARKDOWN_EXTENSIONS.has(extension) ? value.slice(0, -extension.length) : value
}

function normalizeZipPath(value: string) {
  const normalized = value.replace(/\\/g, '/').normalize('NFC')
  if (normalized.startsWith('/') || normalized.split('/').some((segment) => segment === '..')) {
    return null
  }
  return normalized.split('/').filter(Boolean).join('/')
}

function shouldIgnorePath(path: string) {
  return path.split('/').some((segment) => IGNORED_SEGMENTS.has(segment))
}

function normalizeParentPath(value: string) {
  return value === '.' ? '' : normalizeLookupPath(value)
}

function normalizeLookupPath(value: string) {
  return value
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean)
    .join('/')
    .toLowerCase()
}

function isExternalHref(value: string) {
  return /^[a-z][a-z\d+.-]*:/i.test(value)
}

function pushMap<K, V>(map: Map<K, Array<V>>, key: K, value: V) {
  const values = map.get(key) ?? []
  values.push(value)
  map.set(key, values)
}

// Bound decompression before materializing an entry, including archives with incorrect headers.
async function readEntry(file: JSZip.JSZipObject, used: number) {
  const chunks: Buffer[] = []
  return new Promise<Buffer>((resolve,reject)=>{
    // JSZip exposes this per-entry method but only declares the archive-level equivalent.
    const entry = file as JSZip.JSZipObject & { internalStream(type:'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> }
    const stream = entry.internalStream('uint8array')
    stream.on('data', chunk=>{
      used += chunk.byteLength
      try {
        assertUncompressedSize(used)
        chunks.push(Buffer.from(chunk))
      } catch (error) {
        stream.pause()
        reject(error)
      }
    }).on('error',reject).on('end',()=>resolve(Buffer.concat(chunks))).resume()
  })
}

function assertUncompressedSize(value: number) {
  if (value > MAX_UNCOMPRESSED_BYTES) {
    throw new Error('Import zip expands to too much data')
  }
}
