import { deployment } from "@/lib/deployment";
import { useRouter } from "@tanstack/react-router";
import { Loader2, LogOut } from "@/components/icons";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ReadFeedback } from "@/components/read-feedback";
import { ProfileImageControls } from "@/components/profile-image-controls";
import { Button } from "@/components/ui/button";
import { SignInMethods } from "./sign-in-methods";
import { SettingsRow } from "@/features/settings/settings-row";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TooltipProvider } from "@/components/ui/tooltip";
import { signOut } from "@/lib/auth/session";
import { timePerf } from "@/lib/perf";
import { loadProfile, updateProfile, type Profile, type ProfilePatch } from "@/lib/profile/api";
import { cacheProfile } from "@/lib/profile/cache";
import { queryKeys } from "@/lib/query";

export function AccountPage() {
  const profileQuery = useQuery({
    queryFn: () => timePerf("settings.query.profile", undefined, loadProfile),
    queryKey: queryKeys.profile(),
  });
  const profile = profileQuery.data;
  if (!profile) return <ReadFeedback query={profileQuery} />;

  return (
    <>
      {profileQuery.error && <ReadFeedback query={profileQuery} />}
      <AccountSettings key={profile.id} profile={profile} />
    </>
  );
}

function AccountSettings({ profile }: { profile: Profile }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<ProfilePatch>({});
  const [processing, setProcessing] = useState(false);
  const name = draft.name ?? profile.name;
  const handle = draft.handle ?? profile.handle ?? "";
  const image = draft.image === undefined ? profile.image : draft.image;
  const changes: ProfilePatch = {};
  if (name.trim() !== profile.name) changes.name = name.trim();
  if (handle.trim() !== (profile.handle ?? "")) changes.handle = handle.trim();
  if (image !== profile.image) changes.image = image;
  const dirty = Object.keys(changes).length > 0;

  const { mutate, error, isPending: saving } = useMutation({
    scope: { id: `preferences:${profile.id}` },
    mutationFn: (patch: ProfilePatch) => updateProfile(profile.id, patch),
    onSuccess: async (nextProfile) => {
      const key = queryKeys.profile();
      if (queryClient.getQueryData<Profile>(key)?.id !== profile.id) return;
      await queryClient.cancelQueries({ queryKey: key });
      cacheProfile(queryClient, nextProfile);
      setDraft({});
      await router.invalidate();
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });

  return (
    <TooltipProvider>
      <div className="space-y-10">
        <section className="scroll-mt-6 space-y-2" id="account">
          <h1 className="text-2xl font-semibold">Account</h1>
          <p className="text-sm text-muted-foreground">
            Manage your profile and sign-in methods.
          </p>
        </section>

        <section className="scroll-mt-6 space-y-4" id="profile">
          <h2 className="text-base font-semibold">Profile</h2>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (saving || processing || !dirty) {
                return;
              }
              mutate(changes);
            }}
          >
            <div className="divide-y gap-0 rounded-lg border bg-card">
              <SettingsRow
                label={
                  <>
                    <Label htmlFor="account-image">Picture</Label>
                    <p className="text-sm text-muted-foreground">
                      Optional. Helps others recognize you.
                    </p>
                  </>
                }
              >
                <ProfileImageControls
                  inputId="account-image"
                  userId={profile.id}
                  email={profile.email}
                  name={name}
                  handle={handle}
                  image={image}
                  loading={false}
                  saving={saving}
                  processing={processing}
                  confirmRemoval
                  onChange={(image) => setDraft((value) => ({ ...value, image }))}
                  onProcessingChange={setProcessing}
                />
              </SettingsRow>

              <SettingsRow
                label={
                  <>
                    <Label htmlFor="account-name">Name</Label>
                    <p className="text-sm text-muted-foreground">
                      Displayed in your profile and collaborator surfaces.
                    </p>
                  </>
                }
              >
                <Input
                  className="w-full"
                  disabled={saving || processing}
                  id="account-name"
                  value={name}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </SettingsRow>

              <SettingsRow
                label={
                  <>
                    <Label htmlFor="account-handle">Handle</Label>
                    <p className="text-sm text-muted-foreground">
                      3-39 chars, lowercase letters, digits, and dashes.
                    </p>
                  </>
                }
              >
                <Input
                  className="w-full"
                  disabled={saving || processing}
                  id="account-handle"
                  value={handle}
                  onChange={(event) =>
                    setDraft({ ...draft, handle: event.target.value.toLowerCase() })
                  }
                />
              </SettingsRow>
            </div>

            {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}

            <div className="flex justify-end">
              <Button disabled={saving || processing || !dirty} type="submit">
                Save profile
                {saving ? <Loader2 data-icon="inline-end" className="ml-2 animate-spin" /> : null}
              </Button>
            </div>
          </form>
        </section>

        <SignInMethods profile={profile} disabled={dirty || processing || saving} />

        {deployment.Account && <deployment.Account />}

        <section className="scroll-mt-6 space-y-4" id="danger">
          <h2 className="text-base font-semibold">Danger zone</h2>
          <div className="divide-y gap-0 rounded-lg border bg-card">
            <SettingsRow
              label={
                <>
                  <Label>Sign out</Label>
                  <p className="text-sm text-muted-foreground">
                    Sign out from this browser session.
                  </p>
                </>
              }
            >
              <div className="flex justify-start md:justify-end">
                <Button
                  onClick={() => {
                    void signOut("/login");
                  }}
                  type="button"
                  variant="outline"
                >
                  <LogOut data-icon="inline-start" />
                  Sign out
                </Button>
              </div>
            </SettingsRow>
            <SettingsRow label={<span className="text-sm font-medium">Delete account</span>}>
              <p className="text-sm text-muted-foreground md:text-right">
                {deployment.accountDeletionEmail ? (
                  <>
                    To request account deletion, email{" "}
                    <a className="underline" href={`mailto:${deployment.accountDeletionEmail}`}>
                      {deployment.accountDeletionEmail}
                    </a>.
                  </>
                ) : "Contact your server administrator to request account deletion."}
              </p>
            </SettingsRow>
          </div>
        </section>
      </div>
    </TooltipProvider>
  );
}
