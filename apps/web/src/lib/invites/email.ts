export function normalizeInviteEmail(value: string) {
  return value.trim().toLocaleLowerCase()
}

export function parseInviteEmails(
  input: string,
  options?: { normalize?: boolean; validOnly?: boolean },
) {
  return Array.from(
    new Set(
      input
        .split(',')
        .map((value) => (options?.normalize ? normalizeInviteEmail(value) : value.trim()))
        .filter((value) => value && (!options?.validOnly || isValidEmail(value))),
    ),
  )
}

export function isValidEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

export function maskInviteEmail(email: string) {
  const [name, domain] = normalizeInviteEmail(email).split('@')
  if (!name || !domain) {
    return '***'
  }

  const visible = name.slice(0, Math.min(2, name.length))
  return `${visible}${'*'.repeat(Math.max(1, name.length - visible.length))}@${domain}`
}
