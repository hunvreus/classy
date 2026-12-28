import { useState } from 'react'

const key = 'classy:local-sort'
type Sort = 'added' | 'name'

export function useLocalSection() {
  const [sort, setSort] = useState<Sort>(() => {
    try { return localStorage.getItem(key) === 'name' ? 'name' : 'added' } catch { return 'added' }
  })
  function update(value: Sort) {
    setSort(value)
    try { localStorage.setItem(key, value) } catch { /* Keep the in-memory choice. */ }
  }
  return { sort, update }
}
