const palette = [
  'var(--color-red-500)',
  'var(--color-amber-500)',
  'var(--color-lime-500)',
  'var(--color-emerald-500)',
  'var(--color-cyan-500)',
  'var(--color-blue-500)',
  'var(--color-indigo-500)',
  'var(--color-purple-500)',
  'var(--color-pink-500)',
] as const

export function colorForUser(id: string) {
  let hash = 0

  for (let index = 0; index < id.length; index += 1) {
    hash = (hash << 5) - hash + id.charCodeAt(index)
    hash |= 0
  }

  return palette[Math.abs(hash) % palette.length]
}

export function remoteCursorColor(value: unknown) {
  if (typeof value === 'string' && (/^#[\da-f]{6}$/i.test(value) || palette.some(color => color === value))) return value
  return '#30bced'
}

export function colorLight(color: string) {
  return color.startsWith('var(')
    ? `color-mix(in oklab, ${color} 20%, transparent)`
    : `${color}33`
}
