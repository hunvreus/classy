import { dirname, posix } from 'node:path'

import type { ImportAllocation, ImportAllocationEntry } from '@/db/app-schema'
import { allocateFileName } from '@/server/files/names'
import { allocateUniqueEntryName, sanitizeEntryName } from '@/lib/workspace/names'
import type { ObsidianImportPlan } from '@/server/imports/obsidian'

type Destination = {
  id: string | null
  path: string
}

type NameLookup = (parentId: string | null) => Promise<Array<string>>
type SavedEntry = Pick<ImportAllocationEntry, 'name' | 'parentId'>

export async function buildImportAllocation(input: {
  destination: Destination
  entryNames: NameLookup
  fileNames: NameLookup
  singleName?: (kind: 'note' | 'file', parentId: string | null, desired: string) => Promise<string>
  plan: ObsidianImportPlan
  previous?: ImportAllocation
  committed?: ReadonlyMap<string, SavedEntry>
}): Promise<ImportAllocation> {
  const folders = collectSourceFolders(input.plan)
  const parents = new Map<string, Destination>()
  const entryNames = new Map<string, string[]>()
  const fileNames = new Map<string, string[]>()

  // A retry keeps the original IDs, respects edits to committed rows, and
  // checks sibling names afresh for entries it still has to create.
  async function allocate(
    kind: 'folders' | 'notes' | 'attachments',
    entries: Array<{ name: string; parentSourcePath: string; sourcePath: string }>,
  ) {
    // Folders share a namespace with notes. A lone attachment can always
    // use the indexed lookup, even when accompanied by other entry types.
    const single = entries.length === 1 && (kind === 'attachments' || (kind === 'notes' && !folders.length))
    const previous = new Map(input.previous?.[kind].map(entry => [entry.sourcePath, entry.id]))
    const results: ImportAllocationEntry[] = []
    for (const { name: desired, sourcePath, parentSourcePath } of entries) {
      const savedId = previous.get(sourcePath)
      if (input.previous && !savedId) continue
      const id = savedId ?? crypto.randomUUID()
      const existing = input.committed?.get(id)
      const parent = parents.get(parentSourcePath) ?? input.destination
      const parentId = existing ? existing.parentId : parent.id
      let name = existing?.name
      if (!name && single && input.singleName) {
        name = await input.singleName(kind === 'attachments' ? 'file' : 'note', parentId, desired)
      }
      if (!name) {
        const isFile = kind === 'attachments'
        const names = isFile
          ? await siblingNames(fileNames, parentId, input.fileNames)
          : await siblingNames(entryNames, parentId, input.entryNames)
        name = isFile
          ? allocateFileName(desired, names)
          : allocateUniqueEntryName(desired, names, kind === 'folders' ? 'Folder' : 'Untitled')
        names.push(name)
      }
      const target = { id, name, parentId, parentSourcePath, path: joinPath(parent.path, name), sourcePath }
      results.push(target)
      if (kind === 'folders') parents.set(sourcePath, target)
    }
    return results
  }

  const entry = (item: { name: string; path: string; normalizedPath: string }) => ({
    name: item.name, sourcePath: item.normalizedPath, parentSourcePath: sourcePath(dirname(item.path)),
  })
  return {
    destinationFolderId: input.destination.id,
    folders: await allocate('folders', folders),
    notes: await allocate('notes', input.plan.notes.map(entry)),
    attachments: await allocate('attachments', input.plan.attachments.map(entry)),
  }
}

export function importTargetPaths(allocation: ImportAllocation) {
  return new Map([
    ...allocation.notes.map((entry) => [entry.sourcePath, entry.path] as const),
    ...allocation.attachments.map((entry) => [entry.sourcePath, entry.path] as const),
  ])
}

function collectSourceFolders(plan: ObsidianImportPlan) {
  const folders = new Map<string, { name: string; parentSourcePath: string; sourcePath: string }>()
  for (const entry of [...plan.notes, ...plan.attachments]) {
    const segments = dirname(entry.path).replace(/\\/g, '/').split('/').filter((segment) => segment && segment !== '.')
    let current = ''
    for (const segment of segments) {
      const parentSourcePath = current
      current = sourcePath(posix.join(current, segment))
      if (!folders.has(current)) {
        folders.set(current, {
          name: sanitizeEntryName(segment, 'Folder'),
          parentSourcePath,
          sourcePath: current,
        })
      }
    }
  }
  return Array.from(folders.values()).sort((left, right) => pathDepth(left.sourcePath) - pathDepth(right.sourcePath))
}

async function siblingNames(cache: Map<string, Array<string>>, parentId: string | null, load: NameLookup) {
  const key = parentId ?? ''
  const cached = cache.get(key)
  if (cached) {
    return cached
  }
  const names = [...await load(parentId)]
  cache.set(key, names)
  return names
}

function sourcePath(value: string) {
  return value
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment && segment !== '.')
    .join('/')
    .toLowerCase()
}

function pathDepth(value: string) {
  return value ? value.split('/').length : 0
}

function joinPath(parent: string, child: string) {
  return [parent, child].filter(Boolean).join('/')
}
