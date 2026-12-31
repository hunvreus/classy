import { suggestionMenu } from './suggestion-menu'
import { EditorSelection, EditorState, Prec, StateEffect, StateField, type Extension } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { openFootnote, footnotes } from "./footnotes"
import { Info, MathBlock, Superscript, Code2, FileEmpty, FileImage, Heading1, Heading2, Heading3, Link, List, ListOrdered, ListTodo, Minus, Quote, Table, type IconComponent } from '@/components/icons'

import { emptyTable } from './tables'
import { tablePosition } from './table-selection'
import { filePicker, openFileSelect, type FileSelectMode } from './inline-actions'
import { canEdit, isBlockedContext, modulo, visualMode } from '@/lib/editor/helpers'
import { insertMathBlock } from './math'

type Command = {
  label: string
  requiresPicker?: boolean
  match: string[]
  icon: IconComponent
  apply: (input: string, from: number, to: number) => { from: number; to: number; insert: string; cursorOffset?: number; openFilePicker?: FileSelectMode; footnote?: boolean }
}

type MenuMode = 'slash' | 'blank'

type MenuState = {
  from: number
  queryFrom: number
  selected: number
  mode: MenuMode
}

const commands: Command[] = [
  { label: 'Heading 1', match: ['h1', 'heading 1', 'title', 'heading'], icon: Heading1, apply: (_, from, to) => ({ from, to, insert: '# ' }) },
  { label: 'Heading 2', match: ['h2', 'heading 2', 'section'], icon: Heading2, apply: (_, from, to) => ({ from, to, insert: '## ' }) },
  { label: 'Heading 3', match: ['h3', 'heading 3', 'subsection'], icon: Heading3, apply: (_, from, to) => ({ from, to, insert: '### ' }) },
  { label: 'Bullet List', match: ['bullet', 'list', 'unordered'], icon: List, apply: (_, from, to) => ({ from, to, insert: '- ' }) },
  { label: 'Numbered List', match: ['numbered', 'ordered', 'list'], icon: ListOrdered, apply: (_, from, to) => ({ from, to, insert: '1. ' }) },
  { label: 'Task List', match: ['task', 'todo', 'checkbox'], icon: ListTodo, apply: (_, from, to) => ({ from, to, insert: '- [ ] ' }) },
  { label: 'Quote', match: ['quote', 'blockquote'], icon: Quote, apply: (_, from, to) => ({ from, to, insert: '> ' }) },
  { label: 'Callout', match: ['alert', 'note', 'tip', 'warning'], icon: Info, apply: (_, from, to) => ({ from, to, insert: '> [!NOTE]\n> ' }) },
  { label: 'Math block', match: ['equation', 'latex'], icon: MathBlock, apply: (_, from, to) => ({ from, to, insert: '$$\n\n$$', cursorOffset: 3 }) },
  { label: 'Footnote', match: ['footnote'], icon: Superscript, apply: (_, from, to) => ({ from, to, insert: '', footnote: true }) },
  { label: 'Code Block', match: ['code', 'snippet', 'fence'], icon: Code2, apply: (_, from, to) => ({ from, to, insert: '```\n\n```', cursorOffset: 4 }) },
  { label: 'Table', match: ['table', 'grid'], icon: Table, apply: (_, from, to) => ({ from, to, insert: emptyTable }) },
  { label: 'Divider', match: ['divider', 'rule', 'separator', 'hr'], icon: Minus, apply: (_, from, to) => ({ from, to, insert: '---' }) },
  { label: 'Link', match: ['link', 'url'], icon: Link, apply: (_, from, to) => ({ from, to, insert: '[label](https://example.com)' }) },
  {
    label: 'Image',
    requiresPicker: true,
    match: ['image', 'img', 'picture'],
    icon: FileImage,
    apply: (_input, from, to) => ({ from, to, insert: '', openFilePicker: 'image' }),
  },
  {
    label: 'File',
    requiresPicker: true,
    match: ['file', 'upload', 'attachment', 'document'],
    icon: FileEmpty,
    apply: (_input, from, to) => ({ from, to, insert: '', openFilePicker: 'all' }),
  },
]

const openMenu = StateEffect.define<{ from: number; queryFrom: number; mode: MenuMode }>({
  map(value, mapping) {
    return {
      from: mapping.mapPos(value.from),
      queryFrom: mapping.mapPos(value.queryFrom),
      mode: value.mode,
    }
  },
})
const { closeMenu, moveSelection, extension } = suggestionMenu<MenuState>('slash')

const menuField = StateField.define<MenuState | null>({
  create() {
    return null
  },
  update(value, tr) {
    let next = value
    let move = 0
    let opened = false

    for (const effect of tr.effects) {
      if (effect.is(closeMenu)) next = null
      else if (effect.is(openMenu)) {
        next = { from: effect.value.from, queryFrom: effect.value.queryFrom, selected: 0, mode: effect.value.mode }
        opened = true
      } else if (effect.is(moveSelection)) move += effect.value
    }

    if (!next) return null

    next = syncMenu(tr.state, next)
    if (!next) return null

    const previousQuery = value ? getQuery(tr.startState, value) : ''
    const nextQuery = getQuery(tr.state, next)
    const options = getOptions(tr.state, next)

    if (!options.length) return next.selected === 0 ? next : { ...next, selected: 0 }
    if (move) return { ...next, selected: modulo(next.selected + move, options.length) }
    if (opened || previousQuery !== nextQuery) return next.selected === 0 ? next : { ...next, selected: 0 }

    const selected = Math.min(next.selected, options.length - 1)
    return selected === next.selected ? next : { ...next, selected }
  },
})

function syncMenu(state: EditorState, value: MenuState) {
  const selection = state.selection.main
  if (!selection.empty || selection.from < value.queryFrom || isBlockedContext(state, selection.from)) return null
  if (state.doc.lineAt(selection.from).number !== state.doc.lineAt(value.queryFrom).number) return null

  const query = state.doc.sliceString(value.queryFrom, selection.from)
  if (!/^[\w-]*$/.test(query)) return null

  if (value.mode === 'blank') {
    const line = state.doc.lineAt(value.queryFrom)
    return state.doc.sliceString(line.from, value.queryFrom).trim() === '' ? value : null
  }

  const trigger = readTrigger(state, selection.from)
  if (!trigger || trigger.from !== value.from) return null

  return { ...value, from: trigger.from, queryFrom: trigger.queryFrom }
}

function getOptions(state: EditorState, value: MenuState) {
  const query = getQuery(state, value)
  const files = state.facet(filePicker)
  return commands.filter(command =>
    (!command.requiresPicker || files) &&
    (!query || [command.label.toLowerCase(), ...command.match].some(entry => entry.includes(query))))
}

function getQuery(state: EditorState, value: MenuState) {
  return state.doc.sliceString(value.queryFrom, state.selection.main.from).toLowerCase().trim()
}

function readTrigger(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos)
  const before = state.doc.sliceString(line.from, pos)
  const match = /(?:^|\s)(\/[\w-]*)$/.exec(before)
  if (!match) return null

  const slashText = match[1]
  return {
    from: pos - slashText.length,
    queryFrom: pos - slashText.length + 1,
  }
}

function applyCommand(view: EditorView, index: number) {
  const menu = view.state.field(menuField, false)
  if (!menu) return false

  const command = getOptions(view.state, menu)[index]
  if (!command) return false

  const to = view.state.selection.main.from
  const result = command.apply(view.state.doc.sliceString(menu.from, to), menu.from, to)
  const math = command.label === 'Math block'
  if (math && view.state.facet(visualMode)) {
    view.dispatch({
      changes: { from: result.from, to },
      selection: { anchor: result.from },
      effects: [closeMenu.of(null), insertMathBlock(result.from)],
      userEvent: 'input.complete',
    })
    return true
  }
  if (math || command.label === 'Callout') {
    const line = view.state.doc.lineAt(result.from)
    const before = result.from > line.from ? '\n\n' : ''
    const after = line.to > to && math ? '\n\n' : ''
    result.cursorOffset = before.length + (result.cursorOffset ?? result.insert.length)
    result.insert = before + result.insert + after
  }
  if (result.insert === emptyTable || result.insert === '---') {
    const doc = view.state.doc
    const line = doc.lineAt(result.from)
    const previous = line.number > 1 && doc.line(line.number - 1).text.trim()
    const next = line.number < doc.lines && doc.line(line.number + 1).text.trim()
    const before = result.from > line.from ? '\n\n' : previous ? '\n' : ''
    const after = doc.sliceString(to, line.to).trim() ? '\n\n' : next ? '\n' : ''
    if (result.insert === '---') {
      // A rule after paragraph text would turn it into a Setext heading.
      const rule = result.from === 0 ? '***' : '---'
      result.insert = before + rule + (after || '\n')
      result.cursorOffset = before.length + rule.length + 1
    } else {
      result.insert = before + emptyTable + after
      result.cursorOffset = before.length + 2
    }
  }
  const effects = result.openFilePicker
    ? [
        closeMenu.of(null),
        openFileSelect.of({
          mode: result.openFilePicker,
          position: result.from,
        }),
      ]
    : result.footnote ? [closeMenu.of(null), openFootnote.of({ pos: result.from })] : closeMenu.of(null)

  view.dispatch({
    changes: { from: result.from, to: result.to, insert: result.insert },
    selection: EditorSelection.cursor(result.from + (result.cursorOffset ?? result.insert.length)),
    scrollIntoView: true,
    userEvent: 'input.complete',
    effects,
  })

  return true
}

export const slashCommandsWithTrigger: Extension = [
  footnotes,
  extension({
    field: menuField,
    position: menu => menu.queryFrom,
    items: getOptions,
    apply: (view, _, index) => applyCommand(view, index),
  }),
  Prec.highest(
    keymap.of([
      {
        key: '/',
        preventDefault: true,
        run(view) {
          if (!canEdit(view.state)) return false
          const selection = view.state.selection.main
          const line = view.state.doc.lineAt(selection.from)
          const textBeforeCursor = view.state.doc.sliceString(line.from, selection.from)
          const shouldOpenMenu = selection.empty && !tablePosition(view.state) && /(?:^|\s)$/.test(textBeforeCursor) && !isBlockedContext(view.state, selection.from)

          view.dispatch(
            view.state.update({
              changes: { from: selection.from, to: selection.to, insert: '/' },
              selection: EditorSelection.cursor(selection.from + 1),
              scrollIntoView: true,
              userEvent: 'input',
            }),
          )

          if (shouldOpenMenu) {
            queueMicrotask(() => {
              const head = view.state.selection.main.from
              view.dispatch({ effects: openMenu.of({ from: head - 1, queryFrom: head, mode: 'slash' }) })
            })
          }

          return true
        },
      },
    ]),
  ),
]
