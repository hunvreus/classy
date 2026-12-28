import { EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'

export function canEdit(state: EditorState) {
  return !state.readOnly && state.facet(EditorView.editable)
}

const defaultBlockedNodes = new Set(['FencedCode', 'CodeBlock', 'InlineCode', 'CodeText'])

export function isBlockedContext(
  state: EditorState,
  pos: number,
  blockedNodes: ReadonlySet<string> = defaultBlockedNodes,
) {
  let node = syntaxTree(state).resolveInner(pos, -1)
  while (node) {
    if (blockedNodes.has(node.name)) return true
    if (!node.parent) break
    node = node.parent
  }
  return false
}

export function modulo(value: number, length: number) {
  return ((value % length) + length) % length
}
