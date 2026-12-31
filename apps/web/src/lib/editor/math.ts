import { toTextReplacement } from '@classy/contracts/merge'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorState, MapMode, StateEffect, StateField } from '@codemirror/state'
import { Decoration, WidgetType, type DecorationSet, type EditorView } from '@codemirror/view'
import type { ParseError } from 'katex'
import { mathSourceLimit } from './code-features'
import { adjacentLine, blockRange, canEdit, occupiesWholeLines, singleEdit, visualMode } from './helpers'
import { lineBreakAt, lineEnd } from './line-endings'

type Target = { from: number; source: string; block: boolean }
export type MathDraft = Target & { original: string; value: string; stale: boolean }
export type MathError = { message: string; invalid: boolean }
const open = StateEffect.define<Target | null>()
export const editMath = StateEffect.define<string>()
const options = { trust: false, maxExpand: 500, maxSize: 20 } as const

function afterFormula(state: EditorState, from: number, to: number, block: boolean) {
  const { doc } = state
  if (!block || !occupiesWholeLines(doc, from, to)) return to
  return adjacentLine(state, doc.lineAt(to), true)?.from ?? doc.length
}

// Atomic ranges handle movement, but do not move a cursor already inside
// the Markdown when a mode switch replaces it with a formula.
export const mathSelection = EditorState.transactionFilter.of(tr => {
  if (!tr.effects.length || tr.startState.facet(visualMode) || !tr.reconfigured || !tr.state.facet(visualMode)) return tr
  if (tr.newSelection.ranges.length !== 1 || !tr.newSelection.main.empty) return tr
  const head = tr.newSelection.main.head
  const node = syntaxTree(tr.state).resolveInner(head, tr.newDoc.lineAt(head).from === head ? 1 : -1)
  if (node.name !== 'InlineMath' && node.name !== 'DisplayMath') return tr
  const anchor = afterFormula(tr.state, node.from, node.to, node.name === 'DisplayMath')
  return [tr, { selection: { anchor }, sequential: true }]
})

// At the start/end of a note there may be no adjacent text line. Create it
// only when the user actually types, never on opening or closing a popover.
export const mathBoundaryInput = EditorState.transactionFilter.of(tr => {
  if (!tr.docChanged || !(tr.isUserEvent('input.type') || tr.isUserEvent('input.paste'))) return tr
  const { doc, selection } = tr.startState
  const { head, empty } = selection.main
  if (!empty || selection.ranges.length !== 1) return tr
  const line = doc.lineAt(head)
  if (head !== line.from && head !== lineEnd(line)) return tr
  if (!line.text.includes('$$')) return tr
  const block = blockRange(tr.startState, line)
  if (!block || (head > block.anchor && head < block.head)) return tr
  const edit = singleEdit(tr.changes)
  if (!edit || edit.from !== head || edit.to !== head || !edit.inserted) return tr
  const before = head <= block.anchor
  const at = before ? head + edit.inserted : head
  const edge = before ? at - 1 : at
  if (tr.newDoc.sliceString(edge, edge + 1) === '\n') return tr
  return [tr, { changes: { from: at, insert: '\n' }, sequential: true }]
})

export function insertMathBlock(from: number) {
  return open.of({ from, source: '', block: true })
}

function body(source: string, block: boolean) {
  return block ? source.slice(2, -2).replaceAll('\r\n', '\n').replace(/^[ \t]*\n|\n[ \t]*$/g, '') : source.slice(1, -1)
}

function wrapBlock(source: string, value: string, eol: string) {
  if (source && !source.includes('\n') && !value.includes('\n')) return '$$' + value + '$$'
  const start = /^\$\$[ \t]*\r?\n/.exec(source)?.[0] ?? '$$' + eol
  const end = /\r?\n[ \t]*\$\$$/.exec(source)?.[0] ?? eol + '$$'
  return start + value + end
}

function matches(state: EditorState, { from, source, block }: Target) {
  const node = syntaxTree(state).resolveInner(from + 1, 1)
  return node.name === (block ? 'DisplayMath' : 'InlineMath') && node.from === from &&
    node.to === from + source.length && state.sliceDoc(from, node.to) === source
}

// Only the anchor follows remote edits. A changed or removed formula must
// never be replaced by a draft from an earlier version of the document.
export const mathDraft = StateField.define<MathDraft | null>({
  create: () => null,
  update(draft, tr) {
    for (const effect of tr.effects) {
      if (effect.is(open)) {
        const target = effect.value
        if (!target) return null
        if (draft) continue
        if (!canEdit(tr.state)) return null
        const original = body(target.source, target.block)
        return { ...target, original, value: original, stale: false }
      }
      if (draft && effect.is(editMath)) return { ...draft, value: effect.value }
    }
    if (!draft || !tr.docChanged) return draft
    const mapped = tr.changes.mapPos(draft.from, 1, MapMode.TrackDel)
    const next = { ...draft, from: mapped ?? tr.changes.mapPos(draft.from) }
    next.stale ||= mapped === null || (!!draft.source && !matches(tr.state, next))
    return next
  },
})

export class Formula extends WidgetType {
  constructor(readonly source: string, readonly block: boolean, readonly editable: boolean, readonly preview?: string) {
    super()
  }
  eq(other: WidgetType) {
    return other instanceof Formula && this.source === other.source && this.block === other.block &&
      this.editable === other.editable && this.preview === other.preview
  }
  private get tex() {
    return this.preview ?? body(this.source, this.block)
  }
  coordsAt(el: HTMLElement, pos: number) {
    if (!this.block || !this.source) return null
    const rect = el.getBoundingClientRect()
    const height = parseFloat(getComputedStyle(el).lineHeight)
    if (!Number.isFinite(height)) return null
    const top = pos === 0 ? rect.top - height : rect.bottom
    return { left: rect.left, right: rect.left, top, bottom: top + height }
  }
  toDOM(view: EditorView) {
    const el = document.createElement(this.editable ? 'button' : 'span')
    el.className = this.block ? 'cm-rendered-DisplayMath' : 'cm-rendered-InlineMath'
    if (this.editable) {
      el.setAttribute('type', 'button')
      el.setAttribute('aria-haspopup', 'dialog')
      el.setAttribute('aria-label', this.block ? 'Edit math block' : 'Edit inline math')
      el.onmousedown = event => event.preventDefault()
      // Firefox otherwise inserts a newline into the surrounding contenteditable.
      el.onkeydown = event => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        if (!event.repeat) el.click()
      }
    }
    this.updateDOM(el, view)
    return el
  }
  updateDOM(el: HTMLElement, view: EditorView, previous?: WidgetType) {
    const { source, block, editable, preview } = this
    if (previous && (!(previous instanceof Formula) || block !== previous.block || editable !== previous.editable)) return false
    el.classList.toggle('cm-math-preview', preview !== undefined)
    if (block) el.dataset.length = String(source.length)
    if (editable) {
      el.setAttribute('aria-expanded', String(preview !== undefined))
      if (source !== previous?.source) {
        el.setAttribute('aria-description', body(source, block))
        el.onclick = () => {
          if (!canEdit(view.state) || view.state.field(mathDraft)) return
          const from = view.posAtDOM(el)
          const anchor = afterFormula(view.state, from, from + source.length, block)
          view.dispatch({ selection: { anchor }, effects: open.of({ from, source, block }) })
        }
      }
    }
    // Keep the measured formula in place when opening or closing the popover.
    if (this.tex !== previous?.tex) void this.typeset(el, view)
    return true
  }
  private async typeset(el: HTMLElement, view: EditorView) {
    const { source, block, preview, tex } = this
    if (!tex.trim() || tex.length >= mathSourceLimit) {
      el.textContent = 'Equation'
      return
    }
    try {
      // Load the visual layout and its fonts with the renderer. KaTeX also
      // includes MathML for assistive technology.
      const [{ render }] = await Promise.all([import('katex'), import('katex/dist/katex.css')])
      if (!el.isConnected || (preview !== undefined && view.state.field(mathDraft, false)?.value !== preview)) return
      // Keep the last result visible while a command or fraction is incomplete.
      const result = document.createElement('span')
      render(tex, result, { ...options, displayMode: block })
      el.replaceChildren(...result.childNodes)
    } catch {
      if (preview === undefined) el.textContent = source
      else if (!el.hasChildNodes()) el.textContent = 'Equation'
    }
    view.requestMeasure()
  }
}

// Change just one widget. No parser work or shared text changes while typing.
export function previewMath(decorations: DecorationSet, state: EditorState) {
  const draft = state.field(mathDraft)
  if (!draft || draft.stale) return decorations
  const { from, source, block, value } = draft
  const widget = new Formula(source, block, !!source && canEdit(state), value)
  if (!source) return decorations.update({ add: [Decoration.widget({ widget, side: 1 }).range(from)] })
  const to = from + source.length
  return decorations.update({
    filterFrom: from, filterTo: to,
    filter: (a, b, range) => a !== from || b !== to || !(range.spec.widget instanceof Formula),
    add: [Decoration.replace({ widget }).range(from, to)],
  })
}

function save(view: EditorView, draft: MathDraft) {
  const { state } = view
  const { from, source, block } = draft
  if (draft.stale || !canEdit(state) || (source && !matches(state, draft))) return false
  const line = state.doc.lineAt(from)
  const eol = lineBreakAt(state.doc, line.number)
  const before = !source && state.sliceDoc(line.from, from).trim() ? eol + eol : ''
  const after = !source && from < lineEnd(line) ? eol + eol : ''
  const value = block ? draft.value.replaceAll('\n', eol) : draft.value.trim()
  const next = block ? wrapBlock(source, value, eol) : '$' + value + '$'
  const insert = before + next + after
  const change = toTextReplacement(source, insert)
  const anchor = afterFormula(state, from, from + source.length, block) + insert.length - source.length
  const tr = state.update({
    changes: { from: from + change.from, to: from + change.to, insert: change.newText },
    selection: { anchor },
    effects: open.of(null), userEvent: 'input.format.math',
  })
  // Check the actual parse, including neighboring text and retained CRLFs,
  // before accepting a delimiter that could split the expression.
  const start = from + before.length
  const end = start + next.length
  const tree = ensureSyntaxTree(tr.state, end, 30)
  const node = tree?.resolveInner(start + 1, 1)
  if (node?.name !== (block ? 'DisplayMath' : 'InlineMath') || node.from !== start || node.to !== end) return false
  view.dispatch(tr)
  return true
}

export function closeMath(view: EditorView) {
  view.dispatch({ effects: open.of(null) })
}

function syntaxError({ rawMessage }: ParseError, value: string) {
  // KaTeX reports the first misplaced & when the opening backslash is missing.
  const environment = /^\s*begin\{([a-zA-Z]{1,32}\*?)\}/.exec(value)?.[1]
  if (environment && value.includes('\\end{' + environment + '}')) {
    return 'Invalid LaTeX syntax. Start with \\begin{' + environment + '}.'
  }
  // Parser messages can contain the user's source. Only expose known hints.
  const command = /^Undefined control sequence: (\\[a-zA-Z]{1,32})$/.exec(rawMessage)?.[1]
  if (command) return 'Unknown command “' + command + '”.'
  if (rawMessage.includes("function '$'")) return 'Enter the formula without dollar signs.'
  if (rawMessage === "Expected 'EOF', got '}'") return 'Invalid LaTeX syntax. Remove the extra closing brace.'
  if (/expected '}'/i.test(rawMessage)) return 'Invalid LaTeX syntax. Check for a missing argument or closing brace.'
  return 'Invalid LaTeX syntax.'
}

export async function saveMath(view: EditorView): Promise<MathError | undefined> {
  const draft = view.state.field(mathDraft, false)
  if (!draft || draft.stale || !canEdit(view.state) || !draft.value.trim() || draft.value.length >= mathSourceLimit) return
  if (draft.value === draft.original) {
    closeMath(view)
  } else {
    const katex = await import('katex').catch(() => null)
    if (!view.dom.isConnected || view.state.field(mathDraft, false) !== draft || !canEdit(view.state)) return
    if (!katex) return { invalid: false, message: 'Couldn’t load the math renderer. Try again.' }
    try {
      katex.renderToString(draft.value, { ...options, displayMode: draft.block })
    } catch (error) {
      if (error instanceof katex.ParseError) return { invalid: true, message: syntaxError(error, draft.value) }
      return { invalid: false, message: 'Couldn’t render the formula. Try again.' }
    }
    if (!save(view, draft)) return { invalid: true, message: 'Check for extra dollar signs or line breaks.' }
  }
  view.focus()
}
