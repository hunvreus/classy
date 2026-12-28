import type { WorkspaceUploadResult } from '@/lib/uploads/api'
import { markdownFilename } from '@classy/contracts/drive'
import { Text } from '@codemirror/state'
import { isApplePlatform } from '@/lib/editor/modifiers'
import { fileTypeForExtension } from '@/lib/workspace/file-types'
import { deriveNoteName, sanitizeEntryName } from '@/lib/workspace/names'

export type Entry = { id: string; root: string; name: string; folder: boolean }
type DiskVersion = { version: string; dates?: { createdAt: number | null; updatedAt: number | null } }
type Saved = DiskVersion & { entry: Entry; parents?: Entry[] }
export type PickAction = 'file' | 'folder' | 'drop' | 'openWith'
type Message = Record<string, string>
export type FileBridge = { postMessage(input: Message): Promise<unknown> }

function fileVersion({ version, dates }: DiskVersion) {
  const iso = (time?: number | null) => typeof time === 'number' ? new Date(time).toJSON() ?? undefined : undefined
  return { version, createdAt: iso(dates?.createdAt), updatedAt: iso(dates?.updatedAt) }
}

export function draftFilename(text: string) {
  const title = deriveNoteName(text).replace(/(?:\.(?:md|markdown|mdown))+$/i, '')
  return markdownFilename(sanitizeEntryName(title), 'Untitled')
}

export function revealLabel() {
  if (isApplePlatform()) return 'Reveal in Finder'
  return navigator.platform.startsWith('Win') ? 'Show in File Explorer' : 'Open containing folder'
}

const messages: Record<string, string> = {
  volume: 'Choose a file on the same drive as the note.',
  image: 'Paste a PNG, JPEG, GIF, WebP, BMP or AVIF image.',
  copyChanged: 'This file changed on disk. Refresh before copying the latest version.',
  changed: 'This file changed on disk. Use Save as to keep your edits in a separate file.',
  tooLarge: 'This file exceeds the 64 MB local preview limit.',
  missing: 'This item moved or is no longer available.',
  permission: 'Classy needs permission to access this item.',
  exists: 'That name is already in use.',
  invalidName: 'Choose a valid name and keep the file extension.',
  session: 'Sign in again to copy this file.',
  server: 'Couldn’t reach the server to copy this file.',
  busy: 'Another file operation is in progress.',
  failed: 'Couldn’t access local files.',
}

class DiskError extends Error {
  constructor(readonly code: string) {
    super(messages[code] ?? messages.failed)
  }
}

export function diskMessage(error: unknown) {
  return error instanceof DiskError ? error.message : messages.failed
}

function decodeFile(name: string, encoded: string) {
  const raw = atob(encoded)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  const type = fileTypeForExtension(name.split('.').pop()?.toLowerCase() ?? '')
  const file = new File([bytes], name, { type: type?.mimeType ?? 'application/octet-stream' })
  return { file, type }
}

async function encodeImage(file: File) {
  if (file.size > 64 * 1024 * 1024) throw new DiskError('tooLarge')
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

// Keep file contents and native references out of server queries and offline upload queues.
function requestQueue(bridge: FileBridge) {
  let pending = Promise.resolve()
  return function request<T>(action: string, fields: Message = {}) {
    const result = pending.then(async () => {
      const value = await bridge.postMessage({ action, ...fields })
      if (value && typeof value === 'object' && 'error' in value) throw new DiskError(String(value.error))
      return value as T
    })
    pending = result.then(
      () => {},
      () => {},
    )
    return result
  }
}

// A slow folder search or preview must never delay a quit warning.
export function connectFiles(bridge: FileBridge) {
  const request = requestQueue(bridge)
  const warning = requestQueue(bridge)

  async function write(action: 'saveNew' | 'save' | 'saveAs', fields: Message) {
    const saved = await request<Saved | null>(action, fields)
    return saved && { entry: saved.entry, parents: saved.parents, ...fileVersion(saved) }
  }

  return {
    dirty: (dirty: boolean) => warning<boolean>('dirty', { value: String(dirty) }),
    list: () => request<Entry[]>('list'),
    pick: async (action: PickAction) => action === 'openWith'
      ? request<{ entries: Entry[]; skipped: string[] }>(action)
      : { entries: await request<Entry[] | null>(action) ?? [], skipped: [] },
    textMatches: (ids: string[], query: string) =>
      request<{ hits: string[]; incomplete: boolean }>('textMatches', { ids: JSON.stringify(ids), query }),
    relocate: (id: string) => request<{ entry: Entry; parents: Entry[] } | null>('relocate', { id }),
    download: (name: string, text: string) => request<null>('download', { name, text }),
    children: (id: string) => request<Entry[] | null>('children', { id }),
    createFolder: (id: string, name: string) => request<Entry>('createFolder', { id, name }),
    path: (id: string) => request<string>('path', { id }),
    reveal: (id: string) => request<boolean | null>('reveal', { id }),
    remove: (id: string) => request<boolean>('remove', { id }),
    copy: (id: string, owner: string, origin: string, workspace: string, folder: string | null, version?: string) =>
      request<WorkspaceUploadResult>('copy', { id, owner, origin, workspace, folder: folder ?? '', ...(version && { version }) }),
    read: async (entry: Entry) => {
      const result = await request<(DiskVersion & { bytes: string }) | null>('read', { id: entry.id })
      if (!result) return null
      return { entry, ...fileVersion(result), ...decodeFile(entry.name, result.bytes) }
    },
    stageDrop: () => request<string>('stageDrop'),
    attach: (id: string, mode: 'image' | 'all', token?: string) =>
      request<string[] | null>('attach', token ? { id, mode, token } : { id, mode }),
    paste: async (id: string, file: File) =>
      request<string>('paste', { id, mime: file.type, bytes: await encodeImage(file) }),
    referenceAvailable: (id: string, path: string) => request<boolean>('referenceAvailable', { id, path }),
    reference: async (id: string, path: string) => {
      const { bytes } = await request<{ bytes: string }>('reference', { id, path })
      return decodeFile(path.split('/').at(-1)!, bytes)
    },
    save: (action: 'save' | 'saveAs', id: string, version: string, text: string) =>
      write(action, { id, version, text }),
    saveNew: (text: string, parent?: string) => {
      const name = draftFilename(text)
      return write('saveNew', parent ? { text, name, parent } : { text, name })
    },
  }
}

export type Disk = ReturnType<typeof connectFiles>
export type PreviewFile = NonNullable<Awaited<ReturnType<Disk['read']>>> & { text: null; markdown: false }
export type OpenFile = PreviewFile | (ReturnType<typeof fileVersion> & { entry: Entry; text: Text; markdown: boolean })
export type LocalDocument = OpenFile | { entry?: never; parent?: Entry; text: Text; markdown: true; createdAt?: never; updatedAt?: never }

export function isMarkdown(name: string) {
  return /\.(md|markdown|mdown)$/i.test(name)
}

export async function openFile(disk: Disk, entry: Entry): Promise<OpenFile | null> {
  const result = await disk.read(entry)
  if (!result) return null
  const markdown = isMarkdown(entry.name)
  if (!result.type || result.type.mimeType.startsWith('text/') || markdown) {
    try {
      const decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await result.file.arrayBuffer())
      if (!decoded.includes('\0')) {
        const { version, createdAt, updatedAt } = result
        return { entry, version, createdAt, updatedAt, markdown, text: Text.of(decoded.split('\n')) }
      }
    } catch {
      // Non-UTF-8 files must never be rewritten with replacement characters.
    }
  }
  return { ...result, markdown: false, text: null }
}
