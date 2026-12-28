import { useState } from 'react'
import { PreferencesForm } from '@/features/settings/preferences-page'
import { SettingsNavigation } from '@/features/settings/settings-navigation'
import { useTheme } from '@/components/theme-provider'
import { defaultEditorPreferences, type EditorPreferences } from '@/lib/user/config'
import type { SidebarFooterOptions } from '../sidebar/navigation'
import type { LocalAccount } from './copy-dialog'

const key = 'classy:local-editor'

export function useLocalPreferences() {
  const { theme, setTheme } = useTheme()
  const [settings, setSettings] = useState(() => {
    const defaults = defaultEditorPreferences
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
      return {
        ...defaults,
        editorTextSize: saved?.editorTextSize === 'sm' || saved?.editorTextSize === 'lg' ? saved.editorTextSize : 'base',
        showEditorStats: saved?.showEditorStats === true,
        slashCommandsEnabled: saved?.slashCommandsEnabled !== false,
        formattingToolbarEnabled: saved?.formattingToolbarEnabled !== false,
        previews: { ...defaults.previews, markdown: saved?.markdown !== false },
      }
    } catch { return defaults }
  })
  function update(patch: Partial<EditorPreferences>) {
    const next = { ...settings, ...patch }
    setSettings(next)
    try {
      localStorage.setItem(key, JSON.stringify({
        editorTextSize: next.editorTextSize,
        showEditorStats: next.showEditorStats,
        slashCommandsEnabled: next.slashCommandsEnabled,
        formattingToolbarEnabled: next.formattingToolbarEnabled,
        markdown: next.previews.markdown,
      }))
    } catch { /* Keep preferences available for this session. */ }
  }
  return { preferences: { ...settings, theme }, setTheme, update }
}

export function LocalPreferences({ workspaces, settings, back, navigate, footer }: {
  workspaces?: LocalAccount['items']
  footer: SidebarFooterOptions
  settings: ReturnType<typeof useLocalPreferences>
  back: () => void
  navigate: (path?: string) => void
}) {
  const { preferences, setTheme, update } = settings
  return (
    <SettingsNavigation
      pathname="/settings/preferences"
      local
      footer={footer}
      back={label => <button type="button" onClick={back}>{label}</button>}
      link={(path, label) => <button type="button" onClick={() => path === '/settings/preferences' ? window.scrollTo(0, 0) : navigate(path)}>{label}</button>}
      workspaces={workspaces}
      workspaceLink={(id, label) => <button type="button" onClick={() => navigate('/settings/workspaces/' + id)}>{label}</button>}
    >
      <PreferencesForm local preferences={preferences} setTheme={setTheme}
        setShowEditorStats={showEditorStats => update({ showEditorStats })}
        setSlashCommandsEnabled={slashCommandsEnabled => update({ slashCommandsEnabled })}
        setFormattingToolbarEnabled={formattingToolbarEnabled => update({ formattingToolbarEnabled })}
        setEditorTextSize={editorTextSize => update({ editorTextSize })}
        setPreviewEnabled={(key, enabled) => update({ previews: { ...preferences.previews, [key]: enabled } })}
      />
    </SettingsNavigation>
  )
}
