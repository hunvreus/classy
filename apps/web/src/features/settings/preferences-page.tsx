import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ReadFeedback } from '@/components/read-feedback'
import { readViewPreference, setViewPreference } from '@/lib/profile/api'
import { queryKeys } from '@/lib/query'
import { getHttpErrorDisplay } from '@/lib/http'
import { Laptop, Moon, Sun } from '@/components/icons'
import type { ReactNode } from 'react'

import { SettingsRow } from '@/features/settings/settings-row'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  editorModes,
  type ThemeSetting,
  type CreationLocation,
  type EditorPreferences,
  useEditorPreferences,
} from '@/lib/editor/preferences'

function CreationLocationRow({
  description,
  label,
  onChange,
  value,
}: {
  description: string
  label: string
  onChange?: (value: CreationLocation) => void
  value: CreationLocation
}) {
  return (
    <SettingsRow
      label={
        <>
          <Label>{label}</Label>
          <p className="text-sm text-muted-foreground">{description}</p>
        </>
      }
    >
      <Select disabled={!onChange} onValueChange={next => onChange?.(next as CreationLocation)} value={onChange ? value : ""}>
        <SelectTrigger className="w-full">
          <SelectValue placeholder="Workspace only" />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value="current">Same level as current item</SelectItem>
            <SelectItem value="root">Root folder of the workspace</SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
    </SettingsRow>
  )
}

function SwitchRow({
  checked,
  description,
  id,
  label,
  onChange,
}: {
  checked: boolean
  description: ReactNode
  id: string
  label: string
  onChange?: (checked: boolean) => void
}) {
  return (
    <SettingsRow
      controlClassName="md:flex md:justify-end"
      label={
        <>
          <Label htmlFor={id}>{label}</Label>
          <p className="text-sm text-muted-foreground">{description}</p>
        </>
      }
    >
      <Switch checked={!!onChange && checked} disabled={!onChange} id={id} onCheckedChange={onChange} />
    </SettingsRow>
  )
}

function NotePrivacy() {
  const client = useQueryClient()
  const queryKey = queryKeys.noteViewPreference()
  const preference = useQuery({ queryKey, queryFn: readViewPreference, gcTime: 0 })
  const update = useMutation({
    mutationFn: setViewPreference,
    onSuccess: async data => {
      await client.cancelQueries({ queryKey })
      client.setQueryData(queryKey, data)
      await client.invalidateQueries({ queryKey: queryKeys.allNoteEvents() })
    },
    onError: error => toast.error(getHttpErrorDisplay(error).title),
  })
  return (
    <>
      <ReadFeedback query={preference} />
      {preference.data && <NotePrivacyRow
        enabled={preference.data.enabled}
        pending={update.isPending || !!preference.error}
        onChange={enabled => update.mutate(enabled)}
      />}
    </>
  )
}

function NotePrivacyRow({ enabled, pending, onChange }: {
  enabled?: boolean
  pending?: boolean
  onChange?: (enabled: boolean) => void
}) {
  return (
    <SettingsRow className="md:grid-cols-[minmax(0,1fr)_auto]" controlClassName="flex justify-end" label={
      <>
        <Label htmlFor="share-note-views">Share note views</Label>
        <p className="text-sm text-muted-foreground">
          Show other workspace members when you last opened a note. Turning this off clears your
          shared views across all workspaces. Your Recents stay private.
        </p>
      </>
    }>
      <Switch id="share-note-views" checked={!!enabled} disabled={!onChange || pending} onCheckedChange={onChange} />
    </SettingsRow>
  )
}

export function PreferencesPage() {
  const { profile, ...settings } = useEditorPreferences()
  return (
    <>
      <ReadFeedback query={profile} />
      {profile.data && <PreferencesForm {...settings} />}
    </>
  )
}

type Common = Pick<ReturnType<typeof useEditorPreferences>,
  'setEditorTextSize' | 'setTheme' | 'setShowEditorStats' | 'setPreviewEnabled' | 'setSlashCommandsEnabled' | 'setFormattingToolbarEnabled'> & { preferences: EditorPreferences }
type PreferencesProps = Common & ({ local: true } | (Omit<ReturnType<typeof useEditorPreferences>, 'profile'> & { local?: false }))

export function PreferencesForm(props: PreferencesProps) {
  const {
    preferences,
    setTheme,
    setEditorTextSize,
    setShowEditorStats,
    setPreviewEnabled,
  } = props
  const workspace = props.local ? undefined : props
  return (
    <div className="space-y-10">
      <section className="scroll-mt-6 space-y-2" id="preferences">
        <h1 className="text-2xl font-semibold">Preferences</h1>
        <p className="text-sm text-muted-foreground">{props.local ? 'Customize Local files on this computer. Workspace options are disabled.' : 'Customize your workspace experience.'}</p>
      </section>

      <section className="space-y-4">
        <h2 className="text-base font-semibold">Privacy</h2>
        <div className="rounded-lg border bg-card">
          {props.local ? <NotePrivacyRow /> : <NotePrivacy />}
        </div>
      </section>

      <section className="scroll-mt-6 space-y-4" id="appearance">
        <h2 className="text-base font-semibold">Appearance</h2>
        <div className="divide-y gap-0 rounded-lg border bg-card">
          <SettingsRow
            label={
              <>
              <Label>Theme</Label>
              <p className="text-sm text-muted-foreground">Choose how Classy looks on this device.</p>
              </>
            }
          >
              <Select
                onValueChange={(value) => setTheme(value as ThemeSetting)}
                value={preferences.theme}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="light">
                      <Sun />
                      Light
                    </SelectItem>
                    <SelectItem value="dark">
                      <Moon />
                      Dark
                    </SelectItem>
                    <SelectItem value="system">
                      <Laptop />
                      System
                    </SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
          </SettingsRow>
        </div>
      </section>

      <section className="scroll-mt-6 space-y-4" id="notes-folders">
        <h2 className="text-base font-semibold">Notes & folders</h2>
        <div className="divide-y gap-0 rounded-lg border bg-card">
          <CreationLocationRow
            description="Where toolbar-created notes are placed."
            label="New note location"
            onChange={workspace?.setNewNoteLocation}
            value={preferences.newNoteLocation}
          />
          <CreationLocationRow
            description="Where toolbar-created folders are placed."
            label="New folder location"
            onChange={workspace?.setNewFolderLocation}
            value={preferences.newFolderLocation}
          />
        </div>
      </section>

      <section className="scroll-mt-6 space-y-4" id="editor">
        <h2 className="text-base font-semibold">Editor</h2>
        <div className="divide-y gap-0 rounded-lg border bg-card">
          <SwitchRow
            checked={preferences.showEditorStats}
            description="Show words and characters in the editor header."
            id="show-editor-stats"
            label="Editor summary"
            onChange={setShowEditorStats}
          />
          <SettingsRow
            label={
              <>
              <Label>Text size</Label>
              <p className="text-sm text-muted-foreground">Set the editor text size.</p>
              </>
            }
          >
              <Select
                onValueChange={(value) => {
                  if (value === 'sm' || value === 'base' || value === 'lg') {
                    setEditorTextSize(value)
                  }
                }}
                value={preferences.editorTextSize}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="sm">Small</SelectItem>
                    <SelectItem value="base">Base</SelectItem>
                    <SelectItem value="lg">Large</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
          </SettingsRow>
          <SwitchRow
            checked={preferences.slashCommandsEnabled}
            description={<>Enable the <code>/</code> command menu in the editor.</>}
            id="enable-slash-commands"
            label="Slash commands"
            onChange={props.setSlashCommandsEnabled}
          />
          <SwitchRow
            checked={preferences.commentToolbarEnabled}
            description="Show the comment action when selecting text."
            id="enable-comment-toolbar"
            label="Comment button"
            onChange={workspace?.setCommentToolbarEnabled}
          />
          <SwitchRow
            checked={preferences.formattingToolbarEnabled}
            description="Show formatting options when selecting text."
            id="enable-formatting-toolbar"
            label="Formatting toolbar"
            onChange={props.setFormattingToolbarEnabled}
          />
          <SettingsRow
            label={
              <>
                <Label htmlFor="editor-mode">Default editor</Label>
                <p className="text-sm text-muted-foreground">{props.local ? 'Choose how Markdown files open.' : 'Choosing a mode in the note header overrides this default for that note in this browser.'}</p>
              </>
            }
          >
            <Select
              value={preferences.previews.markdown ? 'live' : 'source'}
              onValueChange={(value) => setPreviewEnabled('markdown', value === 'live')}
            >
              <SelectTrigger id="editor-mode" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {editorModes.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>{label}</SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </SettingsRow>
          <SwitchRow
            checked={preferences.previews.links}
            description="Show preview cards when hovering links."
            id="enable-link-previews"
            label="Link previews"
            onChange={workspace && (checked => setPreviewEnabled('links', checked))}
          />
          <SwitchRow
            checked={preferences.previews.files}
            description="Show preview cards for workspace files and media."
            id="enable-file-previews"
            label="File previews"
            onChange={workspace && (checked => setPreviewEnabled('files', checked))}
          />
          <SwitchRow
            checked={preferences.previews.notes}
            description="Show preview cards for linked notes."
            id="enable-note-previews"
            label="Note previews"
            onChange={workspace && (checked => setPreviewEnabled('notes', checked))}
          />
        </div>
      </section>

    </div>
  )
}
