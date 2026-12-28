/** Clears Classy-owned localStorage entries.
 * Input: optional Storage implementation. Side effect: removes keys prefixed with `classy-`.
 */
export function clearClassyLocalStorage(storage: Storage | null = getLocalStorage(), owner?: string | null) {
  if (!storage) {
    return
  }

  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index))

  for (const key of keys) {
    if (!key) {
      continue
    }

    if (key.startsWith('classy-draft-') && (!owner || !key.startsWith('classy-draft-' + owner + ':'))) continue
    if (key.startsWith('classy-sending-') && storage.getItem(key) !== owner) continue
    if (key.startsWith('classy-')) {
      storage.removeItem(key)
    }
  }
}

/** Loads a stored boolean preference.
 * Input: localStorage key and fallback. Output: fallback for missing, invalid, or unavailable storage.
 */
export function loadStoredBool(key: string, fallback: boolean, storage: Storage | null = getLocalStorage()) {
  if (!storage) {
    return fallback
  }

  try {
    const value = storage.getItem(key)

    if (value === 'true') {
      return true
    }

    if (value === 'false') {
      return false
    }

    return fallback
  } catch {
    return fallback
  }
}

/** Saves a boolean preference.
 * Input: localStorage key and value. Side effect: best-effort storage write.
 */
export function saveStoredBool(key: string, value: boolean, storage: Storage | null = getLocalStorage()) {
  if (!storage) {
    return
  }

  try {
    storage.setItem(key, value ? 'true' : 'false')
  } catch {
    // Storage may be unavailable or full; this preference should not block UI interaction.
  }
}

function getLocalStorage() {
  if (typeof window === 'undefined') {
    return null
  }

  try {
    return window.localStorage
  } catch {
    return null
  }
}
