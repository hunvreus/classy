import type { ComponentType } from 'react'

export type DeploymentClient = {
  landingSearch?: (search: Record<string, unknown>) => Record<string, string>
  accountDeletionEmail?: string
  Account?: ComponentType
  onboardingOption?: {
    label: string
    initial: boolean
    save: (checked: boolean) => Promise<void>
  }
  Workspace?: ComponentType<{ workspaceId: string; placement: 'settings' | 'workspace' }>
}

export const deployment: DeploymentClient = {}
