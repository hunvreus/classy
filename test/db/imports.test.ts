import { utimes } from 'node:fs/promises'
import { asc, eq, inArray } from 'drizzle-orm'
import JSZip from 'jszip'
import { expect, it } from 'vitest'

import { db } from '@/db'
import { exportArtifacts, files, folders, imports, jobs, notes, refs, type ImportAllocation } from '@/db/app-schema'
import { ApiError } from '@/server/api-error'
import { deployment } from '@/server/deployment'
import { reindexWorkspaceRefs } from '@/server/refs/indexing'
import { applyImport } from '@/server/imports/apply'
import { buildObsidianImportPlan } from '@/server/imports/obsidian'
import { cleanupExpiredExports } from '@/server/exports/service'
import { deleteObject, headObject, pathForObjectKey, writeObject } from '@/server/storage/object-store'
import { cleanupImportObjects, createImportForUser, performImportJob } from '@/server/imports/service'
import { claimJob, createQueuedJobRow } from '@/server/jobs/service'
import { uploadWorkspaceFilesForUser } from '@/server/uploads/service'
import { insertFolder, insertMember, insertNote, insertUser, insertWorkspace } from './helpers'
import { describeDb, setupDbTests } from './permissions-helpers'

async function setup() {
  const user = await insertUser()
  const workspace = await insertWorkspace(user.id)
  await insertMember(workspace.id, user.id, 'owner')
  return { userId: user.id, workspaceId: workspace.id }
}

describeDb('import and upload lifecycle', () => {
  setupDbTests()

  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

  it('refreshes missing and shadowed links without rebuilding unrelated notes', async () => {
    const { userId, workspaceId } = await setup()
    const folder = await insertFolder(workspaceId)
    const original = await insertNote(workspaceId, { name: 'Topic' })
    const unchanged = await insertNote(workspaceId, { name: 'Other', content: '[[Other]]' })
    const source = await insertNote(workspaceId, {
      name: 'Source', parentFolderId: folder.id,
      content: '[[Topic#Section]] [New](R%C3%A9sum%C3%A9.md) ![[photo.png]]',
    })
    const links = () => db.query.refs.findMany({
      where: eq(refs.workspaceId, workspaceId), orderBy: [asc(refs.sourceNoteId), asc(refs.anchorStart)],
    })
    await reindexWorkspaceRefs(workspaceId)
    const before = await links()
    expect(before.find(link => link.sourceNoteId === source.id)?.targetId).toBe(original.id)
    const uploaded = await uploadWorkspaceFilesForUser(userId, {
      workspaceId, destinationFolderId: folder.id, files: [
        new File(['# Section'], 'Topic.md'), new File(['[[Topic]]'], 'Résumé.md'), new File([png], 'photo.png'),
      ],
    })
    const after = await links()
    const created = new Set(uploaded.created.map(entry => entry.id))
    const targets = after.filter(link => link.sourceNoteId === source.id).map(link => link.targetId)
    expect(new Set(targets)).toEqual(created)
    expect(after.find(link => link.sourceNoteId === unchanged.id)).toEqual(before.find(link => link.sourceNoteId === unchanged.id))
    await reindexWorkspaceRefs(workspaceId)
    const comparable = (rows: typeof after) => rows.map(({ id, createdAt, updatedAt, ...link }) => link)
    expect(comparable(after)).toEqual(comparable(await links()))
  })

  it('keeps extensions and resolves collisions when uploaded names exceed the UTF-8 limit', async () => {
    const { userId, workspaceId } = await setup()
    const name = '字'.repeat(62)
    const result = await uploadWorkspaceFilesForUser(userId, {
      workspaceId, files: [
        new File([png], name + '.png'), new File([png], name + '.PNG'),
        new File(['Text'], name + '.md'), new File(['Other'], 'Other.MD'),
      ],
    })
    expect(result.report.warnings).toEqual([])
    const uploaded = await db.query.files.findMany({ where: eq(files.workspaceId, workspaceId) })
    expect(uploaded.map(file => file.name).sort()).toEqual(['字'.repeat(58) + ' 1.png', '字'.repeat(58) + '.png'])
    const imported = await db.query.notes.findMany({ where: eq(notes.workspaceId, workspaceId) })
    expect(imported.map(note => note.name).sort()).toEqual(['Other', '字'.repeat(59)])
  })

  it.each(['upload', 'archive'])('keeps valid entries and reports a corrupt file in a mixed %s', async (source) => {
    const { userId, workspaceId } = await setup()
    const items = [new File(['Good'], 'note.md'), new File([png], 'good.png'), new File(['bad'], 'bad.png')]
    async function importZip() {
      const zip = new JSZip()
      for (const file of items) zip.file(file.name, await file.arrayBuffer())
      const archive = new File([await zip.generateAsync({ type: 'arraybuffer' })], 'vault.zip')
      const row = await createImportForUser(userId, { workspaceId, source: 'obsidian', files: [archive] })
      try {
        await performImportJob({ importId: row.id }, { finalAttempt: true })
        const saved = await db.query.imports.findFirst({ where: eq(imports.id, row.id) })
        expect(saved?.status).toBe('done')
        return saved!
      } finally {
        await db.delete(jobs).where(eq(jobs.id, row.jobId))
      }
    }
    const result = source === 'archive' ? await importZip() : await uploadWorkspaceFilesForUser(userId, { workspaceId, files: items })
    expect(result.counts).toMatchObject({ attachments: 1, notes: 1, skipped: 1, warnings: 1 })
    expect(result.report.warnings).toEqual([{ path: 'bad.png', message: 'Invalid PNG file', code: 'invalid_file' }])
    expect(await db.query.notes.findMany({ where: eq(notes.workspaceId, workspaceId) })).toHaveLength(1)
    expect(await db.query.files.findMany({ where: eq(files.workspaceId, workspaceId) })).toMatchObject([{ name: 'good.png' }])
  })

  async function plan(entries: Record<string, string | Uint8Array>) {
    const zip = new JSZip()
    for (const [path, body] of Object.entries(entries)) zip.file(path, body)
    return buildObsidianImportPlan(await zip.generateAsync({ type: 'nodebuffer' }), {
      includeAttachments: true, rewriteLinks: false,
    })
  }

  it('allocates new names when an upload wins the same attachment or folder during planning', async () => {
    const { workspaceId, userId } = await setup()
    const result = await applyImport({
      workspaceId, userId, trigger: 'import', destination: { id: null, path: '' }, rewriteLinks: true,
      save: async () => {
        if (await db.query.folders.findFirst({ where: eq(folders.workspaceId, workspaceId) })) return
        await insertFolder(workspaceId, { name: 'sub' })
        await applyImport({
          workspaceId, userId, trigger: 'upload', destination: { id: null, path: '' }, contentTypes: new Map(),
        }, await plan({ 'image.png': png }))
      },
    }, await plan({ 'image.png': png, 'sub/note.md': '![[image.png]]' }))
    expect(result.allocation.folders[0].name).toBe('sub 1')
    expect(result.allocation.attachments[0].path).toBe('image 1.png')
    const note = await db.query.notes.findFirst({ where: eq(notes.workspaceId, workspaceId) })
    expect(note?.content).toContain('image 1.png')
  })

  it('preserves both attachments from concurrent uploads with the same name', async () => {
    const { workspaceId, userId } = await setup()
    const parsed = await plan({ 'image.png': png })
    const apply = () => applyImport({
      workspaceId, userId, trigger: 'upload', destination: { id: null, path: '' }, contentTypes: new Map(),
    }, parsed)
    const results = await Promise.all([apply(), apply()])
    expect(results.map(result => result.allocation.attachments[0].path).sort()).toEqual(['image 1.png', 'image.png'])
  })

  it('uses the live destination path when the folder moves during the import', async () => {
    const { workspaceId, userId } = await setup()
    const root = await insertFolder(workspaceId, { name: 'Before' })
    const result = await applyImport({
      workspaceId, userId, trigger: 'import', destination: { id: root.id, path: root.name }, rewriteLinks: true,
      save: async () => {
        await db.update(folders).set({ name: 'After' }).where(eq(folders.id, root.id))
      },
    }, await plan({ 'sub/image.png': png, 'note.md': '![[sub/image.png]]' }))
    const file = await db.query.files.findFirst({ where: eq(files.id, result.fileIds[0]) })
    expect(file?.path).toBe('After/sub/image.png')
    const note = await db.query.notes.findFirst({ where: eq(notes.workspaceId, workspaceId) })
    expect(note?.content).toContain('After/sub/image.png')
  })

  it.each(['note.md', 'image.png', 'sub/note.md'])('does not put %s inside a trashed destination', async path => {
    const { workspaceId, userId } = await setup()
    const root = await insertFolder(workspaceId)
    await expect(applyImport({
      workspaceId, userId, trigger: 'import', destination: { id: root.id, path: root.name }, rewriteLinks: true,
      save: async () => {
        await db.update(folders).set({ deletedAt: new Date().toISOString() }).where(eq(folders.id, root.id))
      },
    }, await plan({ [path]: path.endsWith('.png') ? png : 'note' }))).rejects.toThrow(/folder/i)
    expect(await db.query.notes.findMany({ where: eq(notes.workspaceId, workspaceId) })).toHaveLength(0)
    expect(await db.query.files.findMany({ where: eq(files.workspaceId, workspaceId) })).toHaveLength(0)
    expect(await db.query.folders.findMany({ where: eq(folders.workspaceId, workspaceId) })).toHaveLength(1)
  })

  it('retains committed IDs and resolves newly occupied names on retry', async () => {
    const { workspaceId, userId } = await setup()
    const parsed = await plan({ 'A.md': 'A', 'B.md': '[[A]]', 'sub/image.png': png })
    let previous: ImportAllocation | undefined
    const input = {
      workspaceId, userId, trigger: 'import' as const, destination: { id: null, path: '' }, rewriteLinks: true,
      save: async (allocation: ImportAllocation) => { previous = allocation },
    }
    await expect(applyImport({ ...input, save: async allocation => {
      await input.save(allocation)
      throw new Error('interrupted')
    } }, parsed)).rejects.toThrow('interrupted')
    const [a, b] = previous!.notes
    await insertNote(workspaceId, { id: a.id, name: 'Renamed', content: 'custom' })
    await insertNote(workspaceId, { name: 'B' })
    await insertFolder(workspaceId, { name: 'sub' })

    const result = await applyImport({ ...input, previous }, parsed)
    expect(result.allocation.folders[0].name).toBe('sub 1')
    expect(result.allocation.attachments[0].path).toBe('sub 1/image.png')
    expect(await db.query.notes.findFirst({ where: eq(notes.id, a.id) })).toMatchObject({ name: 'Renamed', content: 'custom' })
    expect(await db.query.notes.findFirst({ where: eq(notes.id, b.id) })).toMatchObject({ name: 'B 1', content: expect.stringContaining('Renamed') })
    await applyImport({ ...input, previous: result.allocation }, parsed)
    expect(await db.query.notes.findMany({ where: eq(notes.workspaceId, workspaceId) })).toHaveLength(3)
    expect(await db.query.files.findMany({ where: eq(files.workspaceId, workspaceId) })).toHaveLength(1)
  })

  it('does not redirect a queued import to the workspace root when its destination has been purged', async () => {
    const { userId, workspaceId } = await setup()
    const root = await insertFolder(workspaceId)
    const row = await createImportForUser(userId, {
      workspaceId, source: 'markdown', destinationFolderId: root.id, files: [new File([await new JSZip().file('Note.md', 'Hello').generateAsync({ type: 'arraybuffer' })], 'notes.zip')],
    })
    try {
      await db.delete(folders).where(eq(folders.id, root.id))
      const job = await db.query.jobs.findFirst({ where: eq(jobs.id, row.jobId) })
      await expect(performImportJob(job!.payload as { importId: string }, { finalAttempt: true })).rejects.toThrow(/destination folder/)
      expect(await db.query.notes.findMany({ where: eq(notes.workspaceId, workspaceId) })).toHaveLength(0)
      await expect(headObject('imports', row.storageKey)).rejects.toMatchObject({ status: 404 })
    } finally {
      await db.delete(jobs).where(eq(jobs.id, row.jobId))
    }
  })

  it('reclaims orphaned archives while preserving queued jobs and recent objects', async () => {
    const { userId, workspaceId } = await setup()
    const old = new Date('2011-05-01')
    const now = new Date('2011-05-05').toISOString()
    const queued = workspaceId + '/queued.zip'
    const orphan = workspaceId + '/nested/orphan.zip'
    const failed = workspaceId + '/failed.zip'
    const recent = workspaceId + '/new.zip'
    for (const bucket of ['imports', 'exports'] as const) {
      for (const key of [orphan, recent]) {
        await writeObject(bucket, key, 'artifact')
        if (key === orphan) await utimes(pathForObjectKey(bucket, key), old, old)
      }
    }
    for (const storageKey of [queued, failed]) {
      await writeObject('imports', storageKey, 'data')
      await utimes(pathForObjectKey('imports', storageKey), old, old)
      await db.insert(imports).values({
        id: crypto.randomUUID(), workspaceId, createdByUserId: userId, source: 'obsidian', storageKey,
        originalFileName: 'input.zip', createdAt: now, updatedAt: now, status: storageKey === queued ? 'queued' : 'failed',
      })
    }
    try {
      await cleanupExpiredExports(now)
      await cleanupImportObjects(now)
      for (const bucket of ['imports', 'exports'] as const) {
        await expect(headObject(bucket, orphan)).rejects.toMatchObject({ status: 404 })
        expect((await headObject(bucket, recent)).contentLength).toBe(8)
      }
      expect((await headObject('imports', queued)).contentLength).toBe(4)
      await expect(headObject('imports', failed)).rejects.toMatchObject({ status: 404 })
    } finally {
      for (const bucket of ['imports', 'exports'] as const) {
        for (const key of [orphan, recent, queued, failed]) await deleteObject(bucket, key)
      }
    }
  })

  it('reports a capacity refusal without failing the other uploads', async () => {
    const { userId, workspaceId } = await setup()
    const check = deployment.checkCapacity
    try {
      deployment.checkCapacity = async () => { throw new ApiError(409, 'Workspace storage limit reached.') }
      await expect(uploadWorkspaceFilesForUser(userId, {
        workspaceId, files: [new File([png], 'large.png')],
      })).rejects.toMatchObject({ status: 409, message: 'Workspace storage limit reached.' })
      const result = await uploadWorkspaceFilesForUser(userId, {
        workspaceId,
        files: [new File(['Good'], 'note.md'), new File([png], 'large.png')],
      })
      expect(result.counts).toMatchObject({ attachments: 0, notes: 1, skipped: 1, warnings: 1 })
      expect(result.report.warnings).toMatchObject([{ path: 'large.png', message: 'Workspace storage limit reached.' }])
    } finally {
      deployment.checkCapacity = check
    }
  })

  it.each(['imports', 'exports'] as const)('stops retrying a crashed final %s attempt and releases the queue', async queue => {
    const { userId, workspaceId } = await setup()
    const expired = createQueuedJobRow({ queue, type: 'expired', priority: 100, maxAttempts: 1, payload: {} })
    const next = createQueuedJobRow({ queue, type: 'next', priority: 99, payload: {} })
    const row = {
      id: crypto.randomUUID(), jobId: expired.id, workspaceId, createdByUserId: userId, status: 'running',
      createdAt: expired.createdAt, updatedAt: expired.createdAt,
    }
    await db.insert(jobs).values([expired, next])
    try {
      if (queue === 'imports') {
        await db.insert(imports).values({ ...row, source: 'obsidian', originalFileName: 'archive.zip' })
      } else {
        await db.insert(exportArtifacts).values({ ...row, scope: 'workspace', format: 'markdown', name: 'archive' })
      }
      const claim = { workerId: 'worker', queues: [queue] }
      expect((await claimJob({ ...claim, lockMs: -100 }))?.id).toBe(expired.id)
      expect((await claimJob(claim))?.id).toBe(next.id)
      const failed = await db.query.jobs.findFirst({ where: eq(jobs.id, expired.id) })
      expect(failed).toMatchObject({ status: 'failed', attempts: 1, lockedBy: null, lockedUntil: null })
      const records = queue === 'imports' ? imports : exportArtifacts
      const [artifact] = await db.select().from(records).where(eq(records.id, row.id))
      expect(artifact).toMatchObject({ status: 'failed', error: failed?.lastError, finishedAt: failed?.finishedAt })
    } finally {
      await db.delete(jobs).where(inArray(jobs.id, [expired.id, next.id]))
    }
  })
})
