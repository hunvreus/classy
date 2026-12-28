import { applyTheme, readStoredTheme } from '@/lib/theme'

const dark = matchMedia('(prefers-color-scheme: dark)')
const theme = () => applyTheme(readStoredTheme())
dark.addEventListener('change', theme)
theme()
