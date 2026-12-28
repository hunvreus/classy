import { describe, expect, it } from 'vitest'
import type { WebsocketProvider } from 'y-websocket'

import { readRemotePresenceUsers } from '@/features/workspace/editor/collab-utils'
import { toCollabAwarenessAgent, toCollabAwarenessUser, toCollabUser } from '@/lib/collab/presence'

describe('collab presence', () => {
  it('uses handle as the caret label when display name is missing', () => {
    const user = toCollabUser({
      email: 'ada@example.com',
      handle: 'ada',
      id: 'user-1',
      image: null,
      name: null,
    })

    expect(toCollabAwarenessUser(user, '#0ea5e9')).toMatchObject({
      displayName: null,
      email: 'ada@example.com',
      handle: 'ada',
      name: 'ada',
    })
  })

  it('keeps display name ahead of handle for caret labels', () => {
    const user = toCollabUser({
      email: 'ada@example.com',
      handle: 'ada',
      id: 'user-1',
      image: null,
      name: 'Ada Lovelace',
    })

    expect(toCollabAwarenessUser(user, '#0ea5e9').name).toBe('Ada Lovelace')
  })

  it('marks agent awareness users explicitly', () => {
    expect(toCollabAwarenessAgent({
      color: '#0ea5e9',
      id: 'agent:agent-1',
      name: 'Codex',
    })).toMatchObject({
      displayName: 'Codex',
      id: 'agent:agent-1',
      kind: 'agent',
      name: 'Codex',
    })
  })

  it('keeps awareness colors on remote presence users', () => {
    const states = new Map<number, unknown>([
      [1, { user: { id: 'current-user' } }],
      [
        2,
        {
          user: {
            color: '#84cc16',
            colorLight: '#84cc1633',
            displayName: 'Codex',
            id: 'agent:agent-1',
            kind: 'agent',
            name: 'Codex',
          },
        },
      ],
    ])
    const provider = {
      awareness: {
        clientID: 1,
        getStates: () => states,
      },
    } as unknown as WebsocketProvider

    expect(readRemotePresenceUsers(provider, 'current-user')).toEqual([
      {
        color: '#84cc16',
        colorLight: '#84cc1633',
        email: null,
        handle: null,
        id: 'agent:agent-1',
        image: null,
        kind: 'agent',
        name: 'Codex',
      },
    ])
  })
})
