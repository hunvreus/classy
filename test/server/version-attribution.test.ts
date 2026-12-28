import { describe, expect, it } from 'vitest'

import { buildVersionAttributionPayload, compactEdits } from '@/server/workspace/version-attribution'

describe('version attribution', () => {
  it('bounds oversized pending edits without splitting surrogate pairs or changing offsets', () => {
    const prefix = 'x'.repeat(63_999)
    const oldText = prefix + '🙂'
    const edit = {
      actorKind: 'user' as const, userId: 'u', agentId: null, sequence: 3, createdAt: 'now',
      fromPos: 2, toPos: 2 + oldText.length, oldText, newText: '🙂'.repeat(40_000), truncated: false,
    }
    expect(compactEdits([edit])).toEqual([{
      ...edit, oldText: prefix, newText: '🙂'.repeat(32_000), truncated: true,
    }])
  })

  it('groups adjacent UTF-16 typing and deletion runs without crossing authors or cursor jumps', () => {
    const edit = (fromPos: number, newText: string, oldText = '', userId = 'a') => ({
      actorKind: 'user' as const, agentId: null, userId, createdAt: 'now', sequence: 0,
      fromPos, toPos: fromPos + oldText.length, newText, oldText, truncated: false,
    })
    const edits = [
      edit(0, '🙂'), edit(2, 'b'), edit(3, 'c', '', 'b'), edit(8, 'd', '', 'b'),
      edit(3, '', 'x'), edit(2, '', 'b'), edit(2, '', 'y'), edit(8, '', 'z'),
      { ...edit(8, '', 'q'), truncated: true },
    ]
    expect(compactEdits(edits)).toEqual([
      edit(0, '🙂b'), edit(3, 'c', '', 'b'), edit(8, 'd', '', 'b'),
      edit(2, '', 'bxy'), edit(8, '', 'z'), edits.at(-1),
    ])
    expect(edits[0].newText).toBe('🙂')
  })

  it('attributes collapsed version hunks to the matching actor', () => {
    const payload = buildVersionAttributionPayload({
      actors: [
        {
          kind: 'user',
          userId: 'user-a',
          firstSeenAt: '2026-01-01T00:00:00.000Z',
          lastSeenAt: '2026-01-01T00:00:01.000Z',
        },
        {
          kind: 'agent',
          agentId: 'agent-b',
          firstSeenAt: '2026-01-01T00:00:02.000Z',
          lastSeenAt: '2026-01-01T00:00:03.000Z',
        },
      ],
      beforeContent: '# Note\n\nOld paragraph\n\n- one',
      afterContent: '# Note\n\nNew paragraph\n\n- one\n- two',
      edits: [
        {
          actorKind: 'user',
          userId: 'user-a',
          agentId: null,
          fromPos: 8,
          toPos: 21,
          oldText: 'Old paragraph',
          newText: 'New paragraph',
          truncated: false,
        },
        {
          actorKind: 'agent',
          userId: null,
          agentId: 'agent-b',
          fromPos: 28,
          toPos: 28,
          oldText: '',
          newText: '\n- two',
          truncated: false,
        },
      ],
      generatedAt: '2026-01-01T00:00:04.000Z',
    })

    expect(payload.complete).toBe(true)
    expect(payload.hunks).toHaveLength(2)
    expect(payload.hunks[0]?.actor).toEqual({ kind: 'user', id: 'user-a' })
    expect(payload.hunks[1]?.actor).toEqual({ kind: 'agent', id: 'agent-b' })
  })

  it('leaves multi-actor ambiguous hunks unassigned', () => {
    const payload = buildVersionAttributionPayload({
      actors: [
        {
          kind: 'user',
          userId: 'user-a',
          firstSeenAt: '2026-01-01T00:00:00.000Z',
          lastSeenAt: '2026-01-01T00:00:01.000Z',
        },
        {
          kind: 'user',
          userId: 'user-b',
          firstSeenAt: '2026-01-01T00:00:00.000Z',
          lastSeenAt: '2026-01-01T00:00:01.000Z',
        },
      ],
      beforeContent: 'Before',
      afterContent: 'After',
      edits: [
        {
          actorKind: 'user',
          userId: 'user-a',
          agentId: null,
          fromPos: 0,
          toPos: 6,
          oldText: 'Before',
          newText: 'After',
          truncated: false,
        },
        {
          actorKind: 'user',
          userId: 'user-b',
          agentId: null,
          fromPos: 0,
          toPos: 6,
          oldText: 'Before',
          newText: 'After',
          truncated: false,
        },
      ],
      generatedAt: '2026-01-01T00:00:04.000Z',
    })

    expect(payload.hunks[0]?.actor).toBeNull()
  })
})

describe('large history comparisons', () => {
  const edits = ['a', 'b'].map((userId, index) => ({
    userId, actorKind: 'user' as const, agentId: null, truncated: false,
    fromPos: 0, toPos: 0, oldText: '', newText: 'changed by ' + index,
  }))
  function compare(beforeContent: string, afterContent: string) {
    return buildVersionAttributionPayload({ beforeContent, afterContent, edits, actors: [], generatedAt: 'now' })
  }

  it('keeps the first matching copy of a repeated line and the deletion-first tie break', () => {
    expect(compare('a\nb\nc', 'b\na\nc').hunks).toMatchObject([
      { kind: 'delete', beforeStartLine: 1, beforeLineCount: 1 },
      { kind: 'insert', afterStartLine: 2, afterLineCount: 1 },
    ])
    expect(compare('z\r\na\r\na', 'a').hunks).toMatchObject([
      { beforeStartLine: 1, beforeLineCount: 1 },
      { beforeStartLine: 3, beforeLineCount: 1 },
    ])
  })

  it('attributes sparse edits even when they are thousands of lines apart', () => {
    const middle = 'unchanged\n'.repeat(12_000)
    const result = compare('first\n' + middle + 'last', 'changed by 0\n' + middle + 'changed by 1')
    expect(result.complete).toBe(true)
    expect(result.hunks).toMatchObject([
      { afterStartLine: 1, actor: { id: 'a' } },
      { afterStartLine: 12_002, actor: { id: 'b' } },
    ])
  })

  it('preserves both authors without guessing on a large rewrite', () => {
    const result = compare('start\n' + 'before\n'.repeat(12_000) + 'end', 'start\n' + 'after\n'.repeat(12_000) + 'end')
    expect(result.complete).toBe(false)
    expect(result.actors.map(a => a.id)).toEqual(['a', 'b'])
    expect(result.hunks).toMatchObject([{
      actor: null, beforeStartLine: 2, afterStartLine: 2, beforeLineCount: 12_000, preview: { truncated: true },
    }])
  })
})
