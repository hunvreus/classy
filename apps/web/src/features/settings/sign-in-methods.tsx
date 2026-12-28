import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowUpRight } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { ReadFeedback } from '@/components/read-feedback'
import { authClient } from '@/lib/auth/client'
import { getConfiguredAuthMethods } from '@/lib/auth/functions'
import { desktopSignInBridge } from '@/lib/auth/social'
import type { Profile } from '@/lib/profile/api'
import { SettingsRow } from './settings-row'

const providers = [
  { id: 'google', label: 'Google', manage: 'https://myaccount.google.com/security' },
  { id: 'github', label: 'GitHub', manage: 'https://github.com/settings/apps/authorizations' },
] as const

const callbackURL = '/settings/account'

export function SignInMethods({ profile, disabled }: { profile: Profile; disabled: boolean }) {
  const methods = useQuery({ queryFn: getConfiguredAuthMethods, queryKey: ['authMethods'] })
  const identities = new Map(profile.identities.map(({ provider, value }) => [provider, value]))
  const connect = useMutation({
    mutationFn: async (provider: typeof providers[number]['id']) => {
      const result = await authClient.linkSocial({ provider, callbackURL, errorCallbackURL: callbackURL })
      if (result.error) throw new Error(result.error.message || 'Unable to connect this account.')
    },
  })
  const failed = new URLSearchParams(window.location.search).has('error')

  return (
    <section className="scroll-mt-6 space-y-4" id="sign-in-methods">
      <h2 className="text-base font-semibold">Sign-in methods</h2>
      <div className="divide-y gap-0 rounded-lg border bg-card">
        <SettingsRow label={<><Label>Email</Label><p className="text-sm text-muted-foreground">{profile.email}</p></>}>
          <div className="flex justify-start md:justify-end">
            <Button disabled type="button" variant="outline">Change email</Button>
          </div>
        </SettingsRow>
        {providers.map(({ id, label, manage }) => {
          const identity = identities.get(label)
          if (!identity && !methods.data?.[id]) return null
          // Desktop sign-in exchanges a session. Linking needs the account in the browser.
          const external = identity ? manage : desktopSignInBridge() ? callbackURL : null
          return (
            <SettingsRow key={id} label={<>
              <Label>{label}</Label>
              <p className="text-sm text-muted-foreground">{identity || 'Not connected'}</p>
            </>}>
              <div className="flex justify-start md:justify-end">
                {external ? (
                  <Button asChild variant="outline">
                    <a href={external} rel="noreferrer" target="_blank">
                      {identity ? 'Manage' : 'Connect in browser'}
                      <ArrowUpRight data-icon="inline-end" className="opacity-50" />
                    </a>
                  </Button>
                ) : (
                  <Button disabled={disabled || connect.isPending} onClick={() => connect.mutate(id)} type="button" variant="outline">
                    Connect
                  </Button>
                )}
              </div>
            </SettingsRow>
          )
        })}
      </div>
      {methods.error && <ReadFeedback query={methods} />}
      {(connect.error || failed) && (
        <p role="alert" className="text-sm text-destructive">
          {connect.error?.message || 'Unable to connect. Sign in with the same email address as your Classy account.'}
        </p>
      )}
    </section>
  )
}
