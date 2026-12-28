import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { markdownEditor } from '@/features/workspace/editor/setup'
import { livePreview } from '@/lib/editor/live-preview'

function typeFence(doc: string, visual: boolean, at = 0) {
  let state = EditorState.create({
    doc, selection: { anchor: at }, extensions: [markdownEditor, visual ? livePreview() : []],
  })
  for (const tick of '```') {
    state = state.update({ ...state.replaceSelection(tick), userEvent: 'input.type' }).state
  }
  return state
}

describe.each([true, false])('fence completion with Visual = %s', (visual) => {
  it.each(['Body', 'Body\n\n```\nExisting\n```', 'Body\n```ts\nconst x = 1\n```', '```\nExisting\n```'])(
    'closes before the following text %j', (after) => {
      const state = typeFence('\n' + after, visual)
      expect(state.doc.toString()).toBe('```\n\n```\n' + after)
      expect(state.selection.main.head).toBe(visual ? 4 : 3)
    },
  )

  it('does not complete a closing fence', () => {
    const doc = '```\nExisting\n'
    expect(typeFence(doc, visual, doc.length).doc.toString()).toBe(doc + '```')
  })
})
