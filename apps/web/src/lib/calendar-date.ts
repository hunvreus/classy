import { parseISO } from 'date-fns'

// Keep wall-clock time separate so timezone offsets never shift the stored day.
export function dayOf(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined
  const date = parseISO(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}
