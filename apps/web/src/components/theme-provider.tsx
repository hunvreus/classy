import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

import {
  DEFAULT_THEME,
  THEME_STORAGE_KEY,
  THEME_CHANGE_EVENT,
  applyTheme,
  isTheme,
  readStoredTheme,
  resolvedTheme,
  storeTheme,
  type Theme,
} from '@/lib/theme'

type ThemeProviderProps = {
  children: ReactNode
  defaultTheme?: Theme
  storageKey?: string
}

type ThemeProviderState = {
  theme: Theme
  resolvedTheme: 'dark' | 'light'
  setTheme: (theme: Theme) => void
}

const ThemeProviderContext = createContext<ThemeProviderState>({
  theme: DEFAULT_THEME,
  resolvedTheme: 'light',
  setTheme: () => {},
})

export function ThemeProvider({
  children,
  defaultTheme = DEFAULT_THEME,
  storageKey = THEME_STORAGE_KEY,
}: ThemeProviderProps) {
  const [theme, setThemeState] = useState<Theme>(defaultTheme)
  const [systemDark, setSystemDark] = useState(false)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setThemeState(readStoredTheme(storageKey, defaultTheme))
    setSystemDark(window.matchMedia('(prefers-color-scheme: dark)').matches)
    setMounted(true)
  }, [defaultTheme, storageKey])

  useEffect(() => {
    if (!mounted) {
      return
    }

    applyTheme(theme)
  }, [mounted, theme])

  useEffect(() => {
    if (!mounted) {
      return
    }

    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => {
      setSystemDark(media.matches)
      if (theme === 'system') {
        applyTheme('system')
      }
    }

    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [mounted, theme])

  useEffect(() => {
    if (!mounted) {
      return
    }

    const onThemeChange = (event: Event) => {
      const nextTheme = event instanceof CustomEvent && isTheme(event.detail) ? event.detail : null
      if (nextTheme) {
        setThemeState(nextTheme)
      }
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey) {
        setThemeState(isTheme(event.newValue) ? event.newValue : defaultTheme)
      }
    }

    window.addEventListener(THEME_CHANGE_EVENT, onThemeChange)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange)
      window.removeEventListener('storage', onStorage)
    }
  }, [defaultTheme, mounted, storageKey])

  const value = useMemo<ThemeProviderState>(() => ({
    theme,
    resolvedTheme: resolvedTheme(theme, systemDark),
    setTheme: (nextTheme) => {
      storeTheme(nextTheme, storageKey)
      setThemeState(nextTheme)
    },
  }), [storageKey, systemDark, theme])

  return (
    <ThemeProviderContext value={value}>
      {children}
    </ThemeProviderContext>
  )
}

export function useTheme() {
  return useContext(ThemeProviderContext)
}
