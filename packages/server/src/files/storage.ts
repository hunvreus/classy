import { pathForObjectKey } from '@/server/storage/object-store'

/**
 * Resolves an internal file storage key to the local-disk path used by the local storage driver.
 * Throws when the key contains unsafe path segments.
 */
export function pathForStorageKey(key: string) {
  return pathForObjectKey('uploads', key)
}
