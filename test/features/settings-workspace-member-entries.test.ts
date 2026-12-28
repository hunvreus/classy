import { describe, expect, it } from 'vitest'

import { workspaceMemberEntries } from '@/features/settings/workspaces/member-entries'
import type { WorkspaceSettings } from '@/lib/workspace/api'

const settings: WorkspaceSettings = {
  role: 'owner',
  invites: [
    {
      createdAt: new Date('2026-01-03T00:00:00.000Z').toISOString(),
      email: 'pending@example.com',
      expiresAt: null,
      id: 'invite-1',
      invitedByUserId: 'user-owner',
      role: 'member',
      status: 'pending',
      updatedAt: new Date('2026-01-03T00:00:00.000Z').toISOString(),
    },
  ],
  members: [
    {
      createdAt: new Date('2026-01-01T00:00:00.000Z').toISOString(),
      email: 'owner@example.com',
      handle: 'owner',
      id: 'user-owner',
      image: null,
      name: 'Owner User',
      role: 'owner',
      status: 'active',
      updatedAt: new Date('2026-01-01T00:00:00.000Z').toISOString(),
    },
    {
      createdAt: new Date('2026-01-02T00:00:00.000Z').toISOString(),
      email: 'admin@example.com',
      handle: 'admin',
      id: 'user-admin',
      image: 'https://example.com/admin.png',
      name: 'Admin User',
      role: 'admin',
      status: 'active',
      updatedAt: new Date('2026-01-02T00:00:00.000Z').toISOString(),
    },
  ],
  workspace: {
    config: {},
    createdAt: new Date('2026-01-01T00:00:00.000Z').toISOString(),
    createdByUserId: 'user-owner',
    default: false,
    handle: 'acme',
    id: 'workspace-1',
    image: null,
    name: 'Acme',
    updatedAt: new Date('2026-01-01T00:00:00.000Z').toISOString(),
  },
}

describe('workspace member entries', () => {
  it('maps active members and pending invites into display entries', () => {
    expect(workspaceMemberEntries(settings, 'all', '')).toMatchObject([
      {
        email: 'owner@example.com',
        handle: 'owner',
        id: 'user-owner',
        kind: 'member',
        role: 'owner',
        status: 'active',
      },
      {
        email: 'admin@example.com',
        handle: 'admin',
        id: 'user-admin',
        image: 'https://example.com/admin.png',
        kind: 'member',
        role: 'admin',
        status: 'active',
      },
      {
        email: 'pending@example.com',
        id: 'invite-1',
        image: null,
        kind: 'invite',
        name: 'pending@example.com',
        role: 'member',
        status: 'pending',
      },
    ])
  })

  it('filters by status and role', () => {
    expect(workspaceMemberEntries(settings, 'status:active', '').map((entry) => entry.id)).toEqual([
      'user-owner',
      'user-admin',
    ])
    expect(workspaceMemberEntries(settings, 'status:pending', '').map((entry) => entry.id)).toEqual(['invite-1'])
    expect(workspaceMemberEntries(settings, 'role:admin', '').map((entry) => entry.id)).toEqual(['user-admin'])
    expect(workspaceMemberEntries(settings, 'role:member', '').map((entry) => entry.id)).toEqual(['invite-1'])
  })

  it('filters by name, email, or handle', () => {
    expect(workspaceMemberEntries(settings, 'all', 'owner user').map((entry) => entry.id)).toEqual(['user-owner'])
    expect(workspaceMemberEntries(settings, 'all', 'ADMIN@EXAMPLE').map((entry) => entry.id)).toEqual(['user-admin'])
    expect(workspaceMemberEntries(settings, 'all', 'pending@example.com').map((entry) => entry.id)).toEqual(['invite-1'])
    expect(workspaceMemberEntries(settings, 'status:active', 'pending@example.com')).toEqual([])
  })

  it('returns no entries without data', () => {
    expect(workspaceMemberEntries(null, 'all', '')).toEqual([])
  })
})
