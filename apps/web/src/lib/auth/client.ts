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
