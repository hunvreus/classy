import type {
  WorkspaceInviteRole,
  WorkspaceRole,
} from '@/lib/workspace/api'

export type Entry =
  | {
      id: string
      kind: 'member'
      name: string
      email: string
      handle: string | null
      role: WorkspaceRole
      status: 'active'
      image: string | null
    }
  | {
      id: string
      kind: 'invite'
      name: string
      email: string
      role: WorkspaceInviteRole
      status: 'pending'
      image: null
    }

export type MemberFilter =
  | 'all'
  | 'status:active'
  | 'status:pending'
  | 'role:owner'
  | 'role:admin'
  | 'role:member'
