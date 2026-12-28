import { HttpError } from '@/lib/http'
import { isValidEmail, normalizeInviteEmail, parseInviteEmails } from './email'

export function inviteRecipients(input: string) {
  const emails = parseInviteEmails(input, { normalize: true })
  if (!emails.length) return { error: 'At least one email is required.' } as const
  const invalid = emails.find(email => !isValidEmail(email))
  if (invalid) return { error: `Invalid email: ${invalid}` } as const
  return { emails } as const
}

// An individual request may both grant access and send mail. Retry only the
// unsent suffix, even when a refresh has not yet reflected earlier grants.
export async function sendInvites(
  emails: string[],
  entries: { email: string }[],
  send: (email: string) => Promise<unknown>,
) {
  const existing = new Set(entries.map(entry => normalizeInviteEmail(entry.email)))
  const remaining = emails.filter(email => !existing.has(email))
  const ignored = emails.filter(email => existing.has(email))
  let invitedCount = 0
  for (const [index, email] of remaining.entries()) {
    try {
      await send(email)
      invitedCount++
    } catch (error) {
      if (error instanceof HttpError && error.code === 'already_workspace_member') {
        ignored.push(email)
        continue
      }
      const message = error instanceof Error ? error.message : 'Unable to send invite.'
      return { ignored, invitedCount, failure: { message, remaining: remaining.slice(index).join(', ') } }
    }
  }
  return { ignored, invitedCount }
}
