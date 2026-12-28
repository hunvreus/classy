import { createContext, useState, type ComponentProps } from 'react'
import { SidebarProvider } from '@/components/ui/sidebar'

export const FocusMode = createContext<{
  active: boolean
  setActive: (value: boolean) => void
} | null>(null)

type Props = Pick<ComponentProps<typeof SidebarProvider>,
  'children' | 'defaultOpen' | 'storageKey' | 'openMobile' | 'onOpenMobileChange'>

export function WorkspaceSidebars(props: Props) {
  const [active, setActive] = useState(false)
  // Temporarily override visibility without writing either saved preference.
  return (
    <FocusMode.Provider value={{ active, setActive }}>
      <SidebarProvider {...props} open={active ? false : undefined}
        onOpenChange={active ? () => setActive(false) : undefined} />
    </FocusMode.Provider>
  )
}
