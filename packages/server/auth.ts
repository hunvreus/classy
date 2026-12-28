import { eq } from 'drizzle-orm'
import { oauthProvider } from '@better-auth/oauth-provider'
import { createHash } from 'node:crypto'
import { drizzleAdapter } from '@better-auth/drizzle-adapter'
import { betterAuth } from 'better-auth'
import { desktopAuth } from '@/server/desktop-auth'
import { emailOTP } from 'better-auth/plugins/email-otp'

import * as authSchema from '@/db/auth-schema'
import { db, provider } from '@/db'
import { authUserAdditionalFields } from '@/lib/auth/additional-fields'
import type { AuthMethods } from '@/lib/auth/config'
import { isEmailConfigured, sendOtpEmail } from '@/server/email/service'
import { materializePendingInvitesForUser } from '@/server/invites/service'
import { getOrCreateWorkspaceForUser } from '@/server/workspace/service'

const mcpUrl = new URL('/api/mcp', process.env.BETTER_AUTH_URL ?? 'http://localhost:3000').href
export const authCookiePrefix = 'classy-auth'
export const authMethods: AuthMethods = {
  email: isEmailConfigured(),
  google: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
  github: Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET),
}

// The OAuth provider seeds resource metadata. Workers allow database I/O only inside a request.
let instance: ReturnType<typeof createAuth> | undefined
export function getAuth() {
  return (instance ??= createAuth())
}

function createAuth() {
  return betterAuth({
    appName: 'Classy',
    secret: process.env.BETTER_AUTH_SECRET,
    baseURL: process.env.BETTER_AUTH_URL ?? 'http://localhost:3000',
    basePath: '/api/auth',
    advanced: {
      database: { joins: true },
      cookiePrefix: authCookiePrefix,
    },
    database: drizzleAdapter(db, {
      provider,
      schema: authSchema,
    }),
    socialProviders: {
      ...(authMethods.google
        ? {
            google: {
              clientId: process.env.GOOGLE_CLIENT_ID as string,
              clientSecret: process.env.GOOGLE_CLIENT_SECRET as string,
            },
          }
        : {}),
      ...(authMethods.github
        ? {
            github: {
              clientId: process.env.GITHUB_CLIENT_ID as string,
              clientSecret: process.env.GITHUB_CLIENT_SECRET as string,
            },
          }
        : {}),
    },
    account: {
      accountLinking: {
        enabled: true,
        allowDifferentEmails: false,
        trustedProviders: [],
      },
    },
    user: {
      additionalFields: authUserAdditionalFields,
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const owner = await db.query.user.findFirst({
              where: eq(authSchema.user.id, session.userId), columns: { suspendedAt: true },
            })
            if (!owner || owner.suspendedAt) return false
          },
          after: async (session) => {
            await getOrCreateWorkspaceForUser(session.userId)
            await materializePendingInvitesForUser(session.userId)
          },
        },
      },
    },
    plugins: [
      desktopAuth,
      oauthProvider({
        loginPage: '/api/connections/login',
        consentPage: '/api/connections/consent',
        disableJwtPlugin: true,
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        scopes: ['classy', 'offline_access'],
        grantTypes: ['authorization_code', 'refresh_token'],
        resources: [mcpUrl],
        clientRegistrationDefaultResources: [mcpUrl],
        storeTokens: { hash: (token) => createHash('sha256').update(token).digest('hex') },
      }),
      ...(authMethods.email
        ? [
            emailOTP({
              expiresIn: 300,
              allowedAttempts: 5,
              resendStrategy: 'reuse',
              storeOTP: 'encrypted',
              sendVerificationOTP: async ({ email, otp, type }) => {
                if (type !== 'sign-in') {
                  return
                }

                await sendOtpEmail(email, otp)
              },
            }),
          ]
        : []),
    ],
  })
}
