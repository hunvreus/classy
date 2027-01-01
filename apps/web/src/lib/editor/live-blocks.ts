import { lineEnd } from './line-endings'
import { footnoteDefinition } from './references'
import { canEdit } from '@/lib/editor/helpers'
import { syntaxTree } from '@codemirror/language'
import { EditorSelection, EditorState, Prec, type Range } from '@codemirror/state'
import { Decoration, EditorView, keymap, WidgetType } from '@codemirror/view'
import type { SyntaxNode, SyntaxNodeRef } from '@lezer/common'

class ListMarker extends WidgetType {
  constructor(readonly marker: string) {
    super()
  }
  eq(other: ListMarker) {
    return this.marker === other.marker
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'cm-preview-marker'
    span.textContent = this.marker
    return span
  }
  ignoreEvent() {
    return false
  }
}

class Checkbox extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly editable: boolean,
    readonly label: string,
  ) {
    super()
  }
  eq(other: Checkbox) {
    return other.checked === this.checked && other.editable === this.editable && other.label === this.label
  }
  updateDOM(wrapper: HTMLElement) {
    const input = wrapper.firstElementChild
    if (!(input instanceof HTMLInputElement)) return false
    input.checked = this.checked
    input.disabled = !this.editable
    input.setAttribute('aria-label', this.label || 'Task completed')
    return true
  }
  toDOM(view: EditorView) {
    const input = document.createElement('input')
    input.type = 'checkbox'
    const wrapper = document.createElement('span')
    wrapper.className = 'cm-task-marker'
    wrapper.append(input)
    this.updateDOM(wrapper)
    // Firefox also inserts Space at the editor selection for a nested checkbox.
    input.onkeydown = (event) => {
      if (event.key !== ' ') return
      event.preventDefault()
      if (!event.repeat) input.click()
    }
    input.onchange = () => {
      toggleTask(view, view.posAtDOM(wrapper))
    }
    return wrapper
  }
}

const markers = new Set(['ListMark', 'TaskMarker', 'QuoteMark', 'HeaderMark'])

// The visible text and the editing commands must agree about which spaces
// belong to a marker. Only a list marker consumes all subsequent indentation.
function markerEnd(state: EditorState, node: SyntaxNode) {
  const { name, to } = node
  if (name === 'HeaderMark' && !node.parent?.name.startsWith('ATXHeading')) return to
  if (name !== 'ListMark') return to + Number(state.sliceDoc(to, to + 1) === ' ')
  const line = state.doc.lineAt(to)
  return to + (/^[ \t]*/.exec(line.text.slice(to - line.from))?.[0].length ?? 0)
}

type Marker = { from: number; to: number; widget?: WidgetType; line?: Range<Decoration> }

export function blockMarker(state: EditorState, ref: SyntaxNodeRef): Marker | undefined {
  if (!markers.has(ref.name)) return
  const { name, from, node } = ref
  const to = markerEnd(state, node)
  if (name === 'HeaderMark') return { from, to }
  const line = state.doc.lineAt(from)
  if (name === 'TaskMarker') {
    const label = state.sliceDoc(node.to, line.to).trim()
    const checked = state.sliceDoc(from + 1, from + 2) !== ' '
    return { from, to, widget: new Checkbox(checked, canEdit(state), label) }
  }
  const before = state.sliceDoc(line.from, from)
  if (name === 'QuoteMark') {
    const quote = Decoration.line({ class: 'cm-preview-quote' })
    return { from, to, line: before.includes('>') ? undefined : quote.range(line.from) }
  }
  // In a quoted list the quote owns its own space. Hide just the list indent.
  const offset = before.lastIndexOf('>') + 1
  const start = offset ? offset + Number(before[offset] === ' ') : 0
  const indent = before.slice(start)
  if (/\S/.test(indent)) return
  const task = node.parent?.getChild('Task')?.getChild('TaskMarker')
  const mark = state.sliceDoc(from, node.to)
  const ordered = /^\d/.test(mark)
  const width = ordered && !task ? Math.max(1.75, mark.length * 0.65 + 0.5) : 1.5
  const padding = indent.replace(/\t/g, '    ').length * 0.5
  const style = '--marker-width:' + width + 'em;--list-offset:' + padding + 'em'
  return {
    from: line.from + start,
    to,
    widget: task ? undefined : new ListMarker(ordered ? mark : '•'),
    line: Decoration.line({ attributes: { class: 'cm-preview-list', style } }).range(line.from),
  }
}

// Read actual Markdown nodes so identical text inside a code block stays editable.
function prefix(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos)
  if (!/^\s*(?:#{1,6}|>|[-+*]|\d+[.)]|\[\^)/.test(line.text)) return null
  let start = line.from
  let end = line.from
  let kind = ''
  let task: number | undefined
  let closing: number | undefined
  syntaxTree(state).iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (node.from < line.from || node.from > line.to) return
      if (node.name === 'FootnoteMark') {
        const definition = footnoteDefinition(state, node.from, node.to)
        if (!definition) return
        kind = node.name
        end = definition.note.body
        return false
      }
      if (!markers.has(node.name)) return
      if (node.name === 'HeaderMark' && !node.node.parent?.name.startsWith('ATXHeading')) return
      if (node.name === 'HeaderMark' && node.from !== node.node.parent?.from) {
        closing = node.from
        return
      }
      if (node.from < end || /\S/.test(state.sliceDoc(end, node.from))) return
      if (node.name === 'TaskMarker') task = node.from
      else start = end
      kind = node.name
      end = markerEnd(state, node.node)
    },
  })
  return kind ? { start, end, kind, line, closing, task } : null
}

export function toggleTask(view: EditorView, marker?: number) {
  const { state } = view
  if (!canEdit(state) || (marker === undefined && state.selection.ranges.length !== 1)) return false
  const from = marker ?? prefix(state, state.selection.main.head)?.task
  if (from === undefined || !/^\[[ xX]\]$/.test(state.sliceDoc(from, from + 3))) return false
  const insert = state.sliceDoc(from + 1, from + 2) === ' ' ? 'x' : ' '
  view.dispatch({ changes: { from: from + 1, to: from + 2, insert }, userEvent: 'input.format' })
  return true
}

function editStart(view: EditorView, enter: boolean) {
  const { state } = view
  const { main, ranges } = state.selection
  if (!canEdit(state) || ranges.length !== 1 || !main.empty) return false
  const block = prefix(state, main.head)
  if (!block) {
    if (enter || main.head !== state.doc.lineAt(main.head).from) return false
    const heading = syntaxTree(state).resolve(main.head, 1)
    if (!heading.name.startsWith('SetextHeading')) return false
    const underline = heading.getChild('HeaderMark')
    if (!underline) return false
    const previous = state.doc.lineAt(underline.from - 1)
    const from = lineEnd(previous)
    view.dispatch({ changes: { from, to: underline.to }, userEvent: 'delete.backward' })
    return true
  }
  const { start, end, kind, line, closing } = block
  if (kind === 'FootnoteMark') return !enter && main.head <= end
  if (enter) {
    if (kind === 'HeaderMark') return false
    if (line.text.slice(end - line.from).trim()) {
      if (kind !== 'TaskMarker' || main.head < end) return false
      // The Markdown command copies blank lines even from a separate group of bullets.
      const marker = state.sliceDoc(line.from, end).replace(/\[[xX]\]( *)$/, '[ ]$1')
      const insert = '\n' + marker
      view.dispatch({
        changes: { from: main.head, insert },
        selection: { anchor: main.head + insert.length },
        scrollIntoView: true,
        userEvent: 'input.type',
      })
      return true
    }
  } else if (main.head > end) return false
  const changes = [{ from: start, to: end }]
  if (closing !== undefined && kind === 'HeaderMark') {
    const space = Number(state.sliceDoc(closing - 1, closing) === ' ')
    changes.push({ from: Math.max(end, closing - space), to: lineEnd(line) })
  }
  view.dispatch({
    changes,
    selection: { anchor: start },
    userEvent: 'delete.backward',
  })
  return true
}

// Home can land inside opening emphasis marks. Keep them around the title
// and put the new heading prefix before them, replacing any existing level.
const changeHeadingLevel = EditorView.inputHandler.of((view, from, to, text) => {
  if (from !== to || !text.endsWith(' ') || view.composing) return false
  const { state } = view
  if (text === ' ' && (!from || state.sliceDoc(from - 1, from) !== '#')) return false
  if (!canEdit(state) || state.selection.ranges.length !== 1) return false
  const block = prefix(state, from)
  const start = block?.end ?? state.doc.lineAt(from).from
  let visible = start
  while (visible < from) {
    const mark = syntaxTree(state).resolveInner(visible, 1)
    if (mark.name !== 'EmphasisMark' && mark.name !== 'StrikethroughMark') break
    if (mark.parent?.from !== visible || mark.from !== visible) break
    visible = mark.to
  }
  const replace = block?.kind === 'HeaderMark' ? block.start : start
  if (replace === visible || from < visible || from - visible > 6) return false
  const marker = state.sliceDoc(visible, from) + text
  if (!/^#{1,6} $/.test(marker)) return false
  const insert = marker + state.sliceDoc(start, visible)
  view.dispatch({
    changes: { from: replace, to, insert },
    selection: { anchor: replace + insert.length },
    userEvent: 'input.type',
  })
  return true
})

export const liveBlocks = [
  changeHeadingLevel,
  Prec.highest(
    keymap.of([
      {
        key: 'ArrowLeft',
        run: (view) => {
          const { state } = view
          const { main, ranges } = state.selection
          if (!main.empty || ranges.length !== 1) return false
          const block = prefix(state, main.head)
          if (!block || main.head !== block.end || block.line.number === 1) return false
          const previous = state.doc.line(block.line.number - 1)
          view.dispatch({
            selection: { anchor: lineEnd(previous) },
            scrollIntoView: true,
            userEvent: 'select',
          })
          return true
        },
      },
      { key: 'Backspace', run: (view) => editStart(view, false) },
      { key: 'Enter', run: (view) => editStart(view, true) },
    ]),
  ),
  // Word and line deletion can cross an atomic marker even from a visible
  // caret. Suppress just that part of the deletion, preserving undo and redo.
  EditorState.changeFilter.of(tr => {
    if (!tr.isUserEvent('delete.backward')) return true
    const protectedRanges: number[] = []
    tr.changes.iterChangedRanges((from, to) => {
      const block = prefix(tr.startState, from)
      if (block?.kind === 'FootnoteMark' && from < block.end && to <= block.line.to)
        protectedRanges.push(block.start, block.end)
    })
    return protectedRanges.length ? protectedRanges : true
  }),
  // Keep the caret and selections extended back to Home in the visible text.
  // Selections across lines can still remove whole definitions.
  EditorState.transactionFilter.of((tr) => {
    if (!tr.selection || tr.selection.ranges.length !== 1) return tr
    const { head, anchor, empty } = tr.selection.main
    if (tr.docChanged && tr.isUserEvent('input.type')) return tr
    if (!empty && (tr.docChanged || anchor < head)) return tr
    const block = prefix(tr.state, head)
    if (!block || head >= block.end) return tr
    if (!empty && (block.kind !== 'FootnoteMark' || anchor > block.line.to || anchor < block.end)) return tr
    return [tr, { selection: EditorSelection.single(empty ? block.end : anchor, block.end), sequential: true }]
  }),
]
