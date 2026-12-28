import { describe, expect, it } from 'vitest'

import {
  defaultEditorPreferences,
  editorPreferencesFromUserConfig,
  normalizeUserConfig,
  type EditorPreferences,
  userConfigFromEditorPreferences,
} from '@/lib/user/config'

describe('user config preferences', () => {
  it('hides header counts by default and preserves explicit preferences', () => {
    expect(editorPreferencesFromUserConfig({}).showEditorStats).toBe(false)
    expect(editorPreferencesFromUserConfig({editor: {showStats: true}}).showEditorStats).toBe(true)
  })

  it('defaults to Visual and respects saved Markdown mode', () => {
    expect(editorPreferencesFromUserConfig({}).previews.markdown).toBe(true)
    const config = normalizeUserConfig({ editor: { previews: { markdown: false } } })
    expect(editorPreferencesFromUserConfig(config).previews.markdown).toBe(false)
  })

  it('round-trips user-specific creation locations', () => {
    const preferences = {
      ...defaultEditorPreferences,
      newFolderLocation: 'root' as const,
      newNoteLocation: 'current' as const,
    }

    expect(userConfigFromEditorPreferences(preferences).creation).toEqual({
      newFolderLocation: 'root',
      newNoteLocation: 'current',
    })
    expect(editorPreferencesFromUserConfig({
      creation: {
        newFolderLocation: 'root',
        newNoteLocation: 'current',
      },
    })).toMatchObject({
      newFolderLocation: 'root',
      newNoteLocation: 'current',
    })
  })

  it('round-trips per-workspace sidebar preferences', () => {
    const preferences: EditorPreferences = {
      ...defaultEditorPreferences,
      sidebar: {
        workspaces: {
          workspace_1: {
            sectionOrder: ['workspace', 'favorites'],
            sections: {
              favorites: {
                sort: 'created' as const,
              },
              workspace: {
                sort: 'updated' as const,
              },
            },
            showFavorites: false,
          },
        },
      },
    }

    expect(userConfigFromEditorPreferences(preferences).sidebar).toEqual({
      workspaces: {
        workspace_1: {
          sectionOrder: ['workspace', 'favorites'],
          sections: {
            favorites: {
              sort: 'created',
            },
            workspace: {
              sort: 'updated',
            },
          },
          showFavorites: false,
        },
      },
    })
    expect(editorPreferencesFromUserConfig({
      sidebar: {
        workspaces: {
          workspace_1: {
            sectionOrder: ['workspace'],
            sections: {
              favorites: {
                sort: 'created',
              },
              workspace: {
                sort: 'updated',
              },
            },
            showFavorites: false,
          },
        },
      },
    })).toMatchObject({
      sidebar: {
        workspaces: {
          workspace_1: {
            sectionOrder: ['workspace', 'favorites'],
            sections: {
              favorites: {
                sort: 'created',
              },
              workspace: {
                sort: 'updated',
              },
            },
            showFavorites: false,
          },
        },
      },
    })
    expect(editorPreferencesFromUserConfig({
      sidebar: {
        workspaces: {
          workspace_2: {
            sections: { workspace: { sort: 'updated' } },
          },
        },
      },
    })).toMatchObject({
      sidebar: {
        workspaces: {
          workspace_2: {
            sections: {
              favorites: {
                sort: 'name',
              },
              workspace: {
                sort: 'updated',
              },
            },
          },
        },
      },
    })
  })

  it('drops retired keyboard settings when normalizing a saved profile', () => {
    const stored = { keyboard: { soundEnabled: true }, editor: { showStats: false } }
    const normalized = normalizeUserConfig(stored)
    expect(normalized).not.toHaveProperty('keyboard')
    expect(normalized.editor?.showStats).toBe(false)
  })

  it('preserves onboarding and communication state while normalizing preferences', () => {
    expect(normalizeUserConfig({
      communications: {
        announcements: {
          source: 'onboarding',
          subscribed: true,
          updatedAt: '2026-07-21T00:00:00.000Z',
        },
      },
      onboarding: {
        completedAt: '2026-07-21T00:00:00.000Z',
      },
    })).toMatchObject({
      communications: {
        announcements: {
          source: 'onboarding',
          subscribed: true,
          updatedAt: '2026-07-21T00:00:00.000Z',
        },
      },
      onboarding: {
        completedAt: '2026-07-21T00:00:00.000Z',
      },
    })
  })
})
