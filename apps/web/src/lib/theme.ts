export type Theme = 'dark' | 'light' | 'system'

export const THEME_STORAGE_KEY = 'classy:theme'
export const DEFAULT_THEME: Theme = 'system'
export const THEME_CHANGE_EVENT = 'classy:theme-change'

export function isTheme(value: string | null | undefined): value is Theme {
  return value === 'dark' || value === 'light' || value === 'system'
}

export function resolvedTheme(theme: Theme, prefersDark: boolean) {
  return theme === 'system' ? (prefersDark ? 'dark' : 'light') : theme
}

export function applyTheme(theme: Theme) {
  if (typeof window === 'undefined') {
    return
  }

  const root = document.documentElement
  const next = resolvedTheme(theme, window.matchMedia('(prefers-color-scheme: dark)').matches)
  root.classList.remove('light', 'dark')
  root.classList.add(next)
  root.style.colorScheme = next
  // WebKit exposes this color to the native window during document changes.
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta) meta.content = getComputedStyle(root).getPropertyValue('--sidebar').trim() || (next === 'dark' ? '#1b1c1e' : '#f4f4f5')
}

export function readStoredTheme(storageKey = THEME_STORAGE_KEY, defaultTheme = DEFAULT_THEME): Theme {
  if (typeof window === 'undefined') {
    return defaultTheme
  }

  try {
    const stored = window.localStorage.getItem(storageKey)
    return isTheme(stored) ? stored : defaultTheme
  } catch {
    return defaultTheme
  }
}

export function storeTheme(theme: Theme, storageKey = THEME_STORAGE_KEY) {
  if (typeof window === 'undefined') {
    return
  }

  try {
    window.localStorage.setItem(storageKey, theme)
  } catch {
    // Storage is optional. The current window can still apply the choice.
  }
  window.dispatchEvent(new CustomEvent<Theme>(THEME_CHANGE_EVENT, { detail: theme }))
}
