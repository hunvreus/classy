import { useEffect, useState } from 'react'
import type { Disk } from './files'

// Paths stay in the bundled view and are resolved only for the requested entry.
export function useLocalPath(disk: Disk, id?: string, refreshed = 0) {
  const [result, setResult] = useState<{ id: string; path: string }>()
  useEffect(() => {
    if (!id) return
    let current = true
    void disk.path(id).then(path => {
      if (current) setResult({ id, path })
    }, () => {
      if (current) setResult(undefined)
    })
    return () => { current = false }
  }, [disk, id, refreshed])
  return result?.id === id ? result?.path : undefined
}
