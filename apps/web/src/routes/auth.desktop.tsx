import { createFileRoute } from '@tanstack/react-router'

import { DesktopSignInPage } from '@/features/auth/desktop-sign-in-page'

export const Route = createFileRoute('/auth/desktop')({
  component: DesktopSignInPage,
})
