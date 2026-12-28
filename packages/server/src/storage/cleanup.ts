import { deleteObject, listObjects, type ObjectBucket } from '@/server/storage/object-store'

const DAY_MS = 24 * 60 * 60 * 1000

// Writers publish bytes before the DB reference. Only reclaim old objects,
// and load retained keys lazily so empty buckets require no directory query.
export async function pruneObjects(
  bucket: ObjectBucket,
  loadRetained: () => Promise<ReadonlySet<string | null>>,
  options: { now?: string; ageMs?: number; renew?: () => Promise<void> } = {},
) {
  const cutoff = (options.now ? Date.parse(options.now) : Date.now()) - (options.ageMs ?? DAY_MS)
  if (!Number.isFinite(cutoff)) throw new Error('Invalid cleanup cutoff')
  let retained: ReadonlySet<string | null> | undefined
  let deleted = 0
  for await (const { key, lastModified } of listObjects(bucket)) {
    if (!key || !lastModified || lastModified.getTime() >= cutoff) continue
    retained ??= await loadRetained()
    if (retained.has(key)) continue
    await options.renew?.()
    await deleteObject(bucket, key)
    deleted++
  }
  return deleted
}
