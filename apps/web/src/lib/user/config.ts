export type ThemeSetting = 'light' | 'dark' | 'system'
export type EditorTextSize = 'sm' | 'base' | 'lg'
export type CreationLocation = 'current' | 'root'
export type SidebarSection = 'favorites' | 'workspace'
export type SidebarSort = 'name' | 'updated' | 'created'
type SidebarSectionPreferences = {
  sort: SidebarSort
}

export type EditorPreviewPreferences = {
  markdown: boolean
  notes: boolean
  files: boolean
  links: boolean
}

export type EditorPreferences = {
  theme: ThemeSetting
  editorTextSize: EditorTextSize
  showEditorStats: boolean
  newFolderLocation: CreationLocation
  newNoteLocation: CreationLocation
  formattingToolbarEnabled: boolean
  commentToolbarEnabled: boolean
  slashCommandsEnabled: boolean
  previews: EditorPreviewPreferences
  sidebar: {
    workspaces: Record<string, WorkspaceSidebarPreferences>
  }
}

export type WorkspaceSidebarPreferences = {
  sectionOrder: Array<SidebarSection>
  sections: Record<SidebarSection, SidebarSectionPreferences>
  showFavorites: boolean
}

type WorkspaceSidebarConfig = Partial<Omit<WorkspaceSidebarPreferences, 'sections'>> & {
  sections?: Partial<Record<SidebarSection, Partial<SidebarSectionPreferences>>>
}

export type UserConfig = {
  communications?: Record<string, { source: string; subscribed: boolean; updatedAt: string }>
  onboarding?: {
    completedAt?: string
  }
  appearance?: {
    theme?: ThemeSetting
  }
  editor?: {
    textSize?: EditorTextSize
    showStats?: boolean
    formattingToolbar?: boolean
    commentToolbar?: boolean
    slashCommands?: boolean
    previews?: Partial<EditorPreviewPreferences>
  }
  creation?: {
    newFolderLocation?: CreationLocation
    newNoteLocation?: CreationLocation
  }
  sidebar?: {
    workspaces?: Record<string, WorkspaceSidebarConfig>
  }
}

export const defaultWorkspaceSidebarPreferences: WorkspaceSidebarPreferences = {
  sectionOrder: ['favorites', 'workspace'],
  sections: {
    favorites: {
      sort: 'name',
    },
    workspace: {
      sort: 'name',
    },
  },
  showFavorites: true,
}

export const defaultEditorPreferences: EditorPreferences = {
  theme: 'system',
  editorTextSize: 'base',
  showEditorStats: false,
  newFolderLocation: 'current',
  newNoteLocation: 'current',
  formattingToolbarEnabled: true,
  commentToolbarEnabled: true,
  slashCommandsEnabled: true,
  previews: {
    markdown: true,
    notes: true,
    files: true,
    links: true,
  },
  sidebar: {
    workspaces: {},
  },
}

export function editorPreferencesFromUserConfig(config: UserConfig | null | undefined): EditorPreferences {
  return {
    theme: config?.appearance?.theme ?? defaultEditorPreferences.theme,
    editorTextSize: config?.editor?.textSize ?? defaultEditorPreferences.editorTextSize,
    showEditorStats: config?.editor?.showStats ?? defaultEditorPreferences.showEditorStats,
    newFolderLocation: normalizeCreationLocation(config?.creation?.newFolderLocation, defaultEditorPreferences.newFolderLocation),
    newNoteLocation: normalizeCreationLocation(config?.creation?.newNoteLocation, defaultEditorPreferences.newNoteLocation),
    formattingToolbarEnabled: config?.editor?.formattingToolbar ?? defaultEditorPreferences.formattingToolbarEnabled,
    commentToolbarEnabled: config?.editor?.commentToolbar ?? defaultEditorPreferences.commentToolbarEnabled,
    slashCommandsEnabled: config?.editor?.slashCommands ?? defaultEditorPreferences.slashCommandsEnabled,
    previews: {
      markdown: config?.editor?.previews?.markdown ?? defaultEditorPreferences.previews.markdown,
      notes: config?.editor?.previews?.notes ?? defaultEditorPreferences.previews.notes,
      files: config?.editor?.previews?.files ?? defaultEditorPreferences.previews.files,
      links: config?.editor?.previews?.links ?? defaultEditorPreferences.previews.links,
    },
    sidebar: {
      workspaces: normalizeWorkspaceSidebarPreferences(config?.sidebar?.workspaces),
    },
  }
}

export function userConfigFromEditorPreferences(preferences: EditorPreferences): UserConfig {
  return {
    appearance: {
      theme: preferences.theme,
    },
    editor: {
      textSize: preferences.editorTextSize,
      showStats: preferences.showEditorStats,
      formattingToolbar: preferences.formattingToolbarEnabled,
      commentToolbar: preferences.commentToolbarEnabled,
      slashCommands: preferences.slashCommandsEnabled,
      previews: preferences.previews,
    },
    creation: {
      newFolderLocation: preferences.newFolderLocation,
      newNoteLocation: preferences.newNoteLocation,
    },
    sidebar: {
      workspaces: preferences.sidebar.workspaces,
    },
  }
}

export function normalizeUserConfig(config: UserConfig | null | undefined): UserConfig {
  const normalized = userConfigFromEditorPreferences(editorPreferencesFromUserConfig(config))

  if (config?.communications) normalized.communications = config.communications
  if (config?.onboarding) {
    normalized.onboarding = config.onboarding
  }

  return normalized
}

function normalizeCreationLocation(value: string | null | undefined, fallback: CreationLocation): CreationLocation {
  if (value === 'current' || value === 'root') {
    return value
  }
  return fallback
}

function normalizeWorkspaceSidebarPreferences(
  value: Record<string, WorkspaceSidebarConfig> | null | undefined,
) {
  const workspaces: Record<string, WorkspaceSidebarPreferences> = {}

  if (!value) {
    return workspaces
  }

  for (const [workspaceId, preferences] of Object.entries(value)) {
    if (!workspaceId) {
      continue
    }

    workspaces[workspaceId] = {
      sectionOrder: normalizeSidebarSectionOrder(preferences.sectionOrder),
      sections: normalizeSidebarSections(preferences),
      showFavorites: preferences.showFavorites ?? defaultWorkspaceSidebarPreferences.showFavorites,
    }
  }

  return workspaces
}

function normalizeSidebarSectionOrder(value: Array<string> | null | undefined): Array<SidebarSection> {
  if (!value) {
    return defaultWorkspaceSidebarPreferences.sectionOrder
  }

  const sections = value.filter((section): section is SidebarSection => section === 'favorites' || section === 'workspace')
  return [
    ...sections,
    ...defaultWorkspaceSidebarPreferences.sectionOrder.filter((section) => !sections.includes(section)),
  ]
}

function normalizeSidebarSections(preferences: WorkspaceSidebarConfig): Record<SidebarSection, SidebarSectionPreferences> {
  return {
    favorites: {
      sort: normalizeSidebarSort(preferences.sections?.favorites?.sort),
    },
    workspace: {
      sort: normalizeSidebarSort(preferences.sections?.workspace?.sort),
    },
  }
}

function normalizeSidebarSort(value: string | null | undefined): SidebarSort {
  if (value === 'name' || value === 'updated' || value === 'created') {
    return value
  }
  return defaultWorkspaceSidebarPreferences.sections.workspace.sort
}
