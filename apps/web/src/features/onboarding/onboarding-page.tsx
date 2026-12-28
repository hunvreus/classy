import { deployment } from '@/lib/deployment'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Loader2 } from '@/components/icons'
import { useEffect, useState } from 'react'

import { StartupStatus } from '@/features/app/startup-status'
import { ReadFeedback } from '@/components/read-feedback'
import { ProfileImageControls } from '@/components/profile-image-controls'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from '@/components/ui/input-group'
import { getHttpErrorDisplay } from '@/lib/http'
import { saveOnboarding } from '@/lib/onboarding/api'
import { cacheProfile } from '@/lib/profile/cache'
import { loadProfile, updateProfile, type Profile } from '@/lib/profile/api'
import { queryKeys } from '@/lib/query'

export function OnboardingPage({ returnHref }: { returnHref: string }) {
  const navigate = useNavigate()
  const [destination, setDestination] = useState(returnHref)
  const query = useQuery({ queryFn: loadProfile, queryKey: queryKeys.profile() })
  const profile = query.data
  const completed = profile?.config.onboarding?.completedAt

  useEffect(() => {
    if (completed) void navigate({ href: destination, replace: true })
  }, [completed, navigate, destination])

  if (!profile && query.error) return <ReadFeedback query={query} />
  if (!profile || completed) return <StartupStatus />
  return (
    <main className="flex min-h-svh items-center justify-center p-4 sm:p-6">
      <ProfileForm key={profile.id} profile={profile} destination={destination} onDestination={setDestination} />
    </main>
  )
}

function ProfileForm({ profile, destination, onDestination }: {
  profile: Profile
  destination: string
  onDestination: (href: string) => void
}) {
  const queryClient = useQueryClient()
  const [name, setName] = useState(profile.name)
  const [handle, setHandle] = useState(profile.handle ?? '')
  const [image, setImage] = useState<string | File | null>(profile.image)
  const option = deployment.onboardingOption
  const [checked, setChecked] = useState(option?.initial ?? false)
  const [busy, setBusy] = useState<'save' | 'upload' | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function finish() {
    if (busy) return
    const nextHandle = handle.trim().toLowerCase()
    if (!name.trim()) return setError('Name is required.')
    if (!/^[a-z0-9](?:[a-z0-9-]{1,37}[a-z0-9])$/.test(nextHandle)) {
      return setError('Handle must be 3–39 characters using lowercase letters, numbers, and dashes.')
    }

    setBusy('save')
    setError(null)
    try {
      const updated = await updateProfile(profile.id, { handle: nextHandle, image, name: name.trim() })
      onDestination(cacheProfile(queryClient, updated, destination) ?? destination)
      setImage(updated.image)
      await option?.save(checked)
      const result = await saveOnboarding({ action: 'complete' })
      queryClient.setQueryData(queryKeys.profile(), result.profile)
    } catch (cause) {
      const { description, requestId } = getHttpErrorDisplay(cause)
      setError(requestId ? `${description} (Request ID ${requestId})` : description)
    } finally {
      setBusy(null)
    }
  }

  return (
    <form className="w-full max-w-sm" aria-labelledby="setup-title" onSubmit={(event) => {
      event.preventDefault()
      void finish()
    }}>
      <Card>
        <CardHeader>
          <CardTitle><h1 id="setup-title">Confirm your details</h1></CardTitle>
          <CardDescription>Choose how you’ll appear to others in Classy.</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup className="gap-4">
            <Field orientation="horizontal" className="grid grid-cols-[4.5rem_minmax(0,1fr)]">
              <FieldLabel htmlFor="onboarding-image">Picture</FieldLabel>
              <ProfileImageControls
                inputId="onboarding-image"
                userId={profile.id}
                email={profile.email}
                name={name}
                handle={handle}
                image={image}
                saving={busy !== null}
                processing={busy === 'upload'}
                onChange={setImage}
                onProcessingChange={(processing) => setBusy(processing ? 'upload' : null)}
              />
            </Field>

            <Field orientation="horizontal" className="grid grid-cols-[4.5rem_minmax(0,1fr)]">
              <FieldLabel htmlFor="onboarding-name">Name</FieldLabel>
              <Input id="onboarding-name" onChange={(event) => setName(event.target.value)} value={name} />
            </Field>

            <Field orientation="horizontal" className="grid grid-cols-[4.5rem_minmax(0,1fr)]">
              <FieldLabel htmlFor="onboarding-handle">Handle</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="onboarding-handle"
                  onChange={(event) => setHandle(event.target.value.toLowerCase())}
                  value={handle}
                />
                <InputGroupAddon>
                  <InputGroupText className="block max-w-[min(30vw,10rem)] truncate max-[360px]:hidden">{window.location.host}/</InputGroupText>
                </InputGroupAddon>
              </InputGroup>
            </Field>
            {option && (
              <Field orientation="horizontal">
                <Checkbox
                  checked={checked}
                  disabled={busy === 'save'}
                  id="onboarding-option"
                  onCheckedChange={(checked) => setChecked(checked === true)}
                />
                <FieldLabel className="font-normal" htmlFor="onboarding-option">
                  {option.label}
                </FieldLabel>
              </Field>
            )}
          </FieldGroup>
          <FieldError className="mt-4">{error}</FieldError>
        </CardContent>
        <CardFooter className="justify-end border-0 bg-transparent pt-0">
          <Button disabled={busy !== null} type="submit">
            Done
            {busy === 'save' && <Loader2 data-icon="inline-end" className="animate-spin" />}
          </Button>
        </CardFooter>
      </Card>
    </form>
  )
}
