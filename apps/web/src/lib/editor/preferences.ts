import { useEffect, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { mergeSettings, useConfigUpdates } from '@/lib/config-updates'
import { loadProfile, updateUserConfig, type Profile } from '@/lib/profile/api'
import { queryKeys } from '@/lib/query'
import { storeTheme } from '@/lib/theme'
import {
  editorPreferencesFromUserConfig,
  type EditorPreviewPreferences,
  type EditorTextSize,
  type CreationLocation,
  type WorkspaceSidebarPreferences,
  type ThemeSetting,
  type UserConfig,
} from '@/lib/user/config'

export const editorModes = [
  { value: 'live', label: 'Visual' },
  { value: 'source', label: 'Markdown' },
] as const

export type {
  EditorPreferences,
  EditorPreviewPreferences,
  EditorTextSize,
  CreationLocation,
  WorkspaceSidebarPreferences,
  ThemeSetting,
} from '@/lib/user/config'

type Patch = Pick<UserConfig, 'appearance' | 'editor' | 'creation' | 'sidebar'>
const queryKey = queryKeys.profile()

export function useEditorPreferences() {
  const client = useQueryClient()
  const profile = useQuery({ queryFn: loadProfile, queryKey })
  const userId = profile.data?.id
  const { config, save: mutate } = useConfigUpdates<Patch>(`preferences:${userId}`, profile.data?.config ?? {}, async patch => {
    if (!userId) throw new Error('Profile is unavailable')
    const saved = await updateUserConfig(userId, patch)
    if (client.getQueryData<Profile>(queryKey)?.id !== userId) return
    await client.cancelQueries({ queryKey })
    client.setQueryData<Profile>(queryKey, current => current?.id === saved.id
      ? { ...current, config: mergeSettings(current.config, patch) }
      : current,
    )
  })
  const preferences = useMemo(() => editorPreferencesFromUserConfig(config), [config])

  useEffect(() => {
    if (userId) storeTheme(preferences.theme)
  }, [preferences.theme, userId])

  const actions = useMemo(() => {
    function save(patch: Patch) {
      if (userId) mutate(patch)
      else toast.error('Wait for your profile to load before changing preferences.')
    }
    return {
      setTheme: (theme: ThemeSetting) => save({ appearance: { theme } }),
      setEditorTextSize: (textSize: EditorTextSize) => save({ editor: { textSize } }),
      setShowEditorStats: (showStats: boolean) => save({ editor: { showStats } }),
      setNewFolderLocation: (newFolderLocation: CreationLocation) => save({ creation: { newFolderLocation } }),
      setNewNoteLocation: (newNoteLocation: CreationLocation) => save({ creation: { newNoteLocation } }),
      setFormattingToolbarEnabled: (formattingToolbar: boolean) => save({ editor: { formattingToolbar } }),
      setCommentToolbarEnabled: (commentToolbar: boolean) => save({ editor: { commentToolbar } }),
      setSlashCommandsEnabled: (slashCommands: boolean) => save({ editor: { slashCommands } }),
      setPreviewEnabled: (preview: keyof EditorPreviewPreferences, enabled: boolean) =>
        save({ editor: { previews: { [preview]: enabled } } }),
      setWorkspaceSidebarPreferences: (id: string, patch: Partial<WorkspaceSidebarPreferences>) =>
        save({ sidebar: { workspaces: { [id]: patch } } }),
    }
  }, [mutate, userId])

  return { profile, preferences, ...actions }
}
