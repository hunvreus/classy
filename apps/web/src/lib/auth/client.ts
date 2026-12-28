import { accountId } from '@/lib/offline/storage'
import { leaveSession, confirmDiscard } from './session'
import { toast } from 'sonner'
import { emailOTPClient, inferAdditionalFields } from 'better-auth/client/plugins'
import { createAuthClient } from 'better-auth/react'

import { authUserAdditionalFields } from '@/lib/auth/additional-fields'

function getAuthBaseURL() {
  if (typeof window !== 'undefined') {
    return new URL('/api/auth', window.location.origin).toString()
  }

  return new URL('/api/auth', process.env.BETTER_AUTH_URL ?? 'http://localhost:3000').toString()
}

export const authClient = createAuthClient({
  baseURL: getAuthBaseURL(),
  plugins: [
    inferAdditionalFields({
      user: authUserAdditionalFields,
    }),
    emailOTPClient(),
  ],
})

export async function signOut(destination: string) {
  const user = accountId()
  if (user && !await confirmDiscard(user)) return
  const result = await authClient.signOut().catch(() => null)
  if (!result || result.error) {
    toast.error('Unable to sign out. Check your connection.')
    return
  }
  await leaveSession(destination, user, { discard: true })
}
