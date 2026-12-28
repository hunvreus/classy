import { Loader2 } from '@/components/icons'
import { useState } from 'react'

import { ProfileImageControls } from '@/components/profile-image-controls'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { useWorkspaceProfileController } from './use-workspace-profile'
import { Label } from '@/components/ui/label'
import { SettingsRow } from '@/features/settings/settings-row'
import type { WorkspaceSettings } from '@/lib/workspace/api'

export function WorkspaceProfileSection({
  workspace,
}: {
  workspace: WorkspaceSettings['workspace']
}) {
  const [processing, setProcessing] = useState(false)
  const { mutate, isPending, variables } = useWorkspaceProfileController(workspace)
  const pending = isPending ? variables : undefined
  return (
    <section className="scroll-mt-6 space-y-4" id="profile">
      <h2 className="text-base font-semibold">Profile</h2>
      <div className="divide-y gap-0 rounded-lg border bg-card">
        <SettingsRow
          label={
            <>
              <Label htmlFor="workspace-image">Picture</Label>
              <p className="text-sm text-muted-foreground">Shown in the workspace switcher and settings.</p>
            </>
          }
        >
          <ProfileImageControls
            key={workspace.id}
            inputId="workspace-image"
            workspaceId={workspace.id}
            name={workspace.name}
            handle={workspace.handle}
            image={workspace.image ?? null}
            saving={isPending}
            processing={processing || pending?.field === 'image'}
            confirmRemoval
            onChange={(file) => mutate({ field: 'image', file })}
            onProcessingChange={setProcessing}
          />
        </SettingsRow>

        <SettingsInputRow
          description="Workspace display name."
          field="name"
          label="Name"
          disabled={isPending || processing}
          saving={pending?.field === 'name'}
          onSave={(value, onSuccess) => mutate({ field: 'name', value }, { onSuccess })}
          value={workspace.name}
        />
        <SettingsInputRow
          description="Unique workspace identifier."
          field="handle"
          label="Handle"
          disabled={isPending || processing}
          readOnly={workspace.default}
          saving={pending?.field === 'handle'}
          onSave={(value, onSuccess) => mutate({ field: 'handle', value }, { onSuccess })}
          value={workspace.handle}
        />
      </div>
    </section>
  )
}

function SettingsInputRow({
  description, disabled, field, label, onSave, readOnly, saving, value,
}: {
  description: string
  disabled: boolean
  field: 'name' | 'handle'
  label: string
  onSave: (value: string, onSuccess: () => void) => void
  readOnly?: boolean
  saving: boolean
  value: string
}) {
  const id = 'workspace-' + field
  const [draft, setDraft] = useState<string>()
  const input = draft ?? value
  const canSave = !disabled && !readOnly && !!input.trim() && input.trim() !== value

  return (
    <SettingsRow
      label={
        <>
          <Label htmlFor={id}>{label}</Label>
          <p className="text-sm text-muted-foreground">{description}</p>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (canSave) onSave(input, () => setDraft(undefined))
        }}
      >
        <InputGroup>
          <InputGroupInput
            disabled={disabled || readOnly}
            id={id}
            onChange={(event) => setDraft(field === 'handle' ? event.target.value.toLowerCase() : event.target.value)}
            value={input}
          />
          {!readOnly && (
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                aria-label={'Save workspace ' + field}
                aria-disabled={!canSave}
                aria-busy={saving}
                className="aria-disabled:opacity-50"
                onClick={(event) => {
                  if (!canSave) event.preventDefault()
                }}
                type="submit"
              >
                Save
                {saving && <Loader2 data-icon="inline-end" className="animate-spin" />}
              </InputGroupButton>
            </InputGroupAddon>
          )}
        </InputGroup>
      </form>
    </SettingsRow>
  )
}
