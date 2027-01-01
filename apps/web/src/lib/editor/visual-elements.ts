import { lineEnd } from './line-endings'
import { calloutTitle } from '@/features/workspace/editor/callout'
import { mathEditor } from '@/features/workspace/editor/math-editor'
import { syntaxTree } from '@codemirror/language'
import { findClusterBreak, RangeSet, StateField, type EditorSelection, type EditorState, type Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { decodeHTMLStrict } from 'entities'
import { Parser } from 'htmlparser2'
import { canEdit, markdownQuery, occupiesWholeLines } from './helpers'
import { FootnoteMarker, footnoteMarker } from './footnotes'
import { Formula, mathDraft, previewMath } from './math'
import type { InlineSpan } from './inline-format'
import { footnoteDefinition } from './references'
import { unchangedSyntax } from './incremental-markdown'

class Label extends WidgetType {
  constructor(readonly cls: string, readonly text = '') { super() }
  eq(other: Label) {
    return this.cls === other.cls && this.text === other.text
  }
  toDOM() {
    const el = document.createElement('span')
    el.className = this.cls
    el.textContent = this.text
    return el
  }
}

class Divider extends WidgetType {
  constructor(readonly length: number) { super() }
  eq(other: Divider) { return other.length === this.length }
  toDOM(view: EditorView) {
    const el = document.createElement('span')
    el.className = 'cm-divider'
    el.setAttribute('role', 'separator')
    el.dataset.length = String(this.length)
    el.onmousedown = event => event.preventDefault()
    el.onclick = () => {
      const anchor = view.posAtDOM(el)
      view.dispatch({ selection: { anchor, head: anchor + this.length }, userEvent: 'select.block' })
      view.focus()
    }
    return el
  }
}

const inlineTags = new Set(['b', 'strong', 'u', 'em', 'i', 's', 'del', 'ins', 'kbd', 'mark', 'small', 'sup', 'sub', 'code'])
const blockTags = new Set(['div', 'p', 'blockquote', 'ol', 'ul', 'li', 'pre', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

// Parse without a browser document so even detached images cannot issue requests.
// Only recreate formatting elements. Never copy attributes, URLs or active content.
function formattedBlock(source: string, host: HTMLElement) {
  let parent = host
  let valid = true
  new Parser({
    onopentag(name) {
      if (!valid || !(inlineTags.has(name) || blockTags.has(name))) { valid = false; return }
      parent = parent.appendChild(document.createElement(name))
    },
    ontext(text) { if (valid) parent.append(text) },
    onclosetag() { if (valid) parent = parent.parentElement ?? host },
  }).end(source)
  if (!valid) host.textContent = source
}

class HtmlPreview extends WidgetType {
  constructor(readonly source: string) { super() }
  eq(other: HtmlPreview) { return this.source === other.source }
  toDOM(view: EditorView) {
    const el = document.createElement('span')
    el.className = 'cm-rendered-HTMLBlock'
    formattedBlock(this.source, el)
    el.onmousedown = event => {
      event.preventDefault()
      const anchor = view.posAtDOM(el) + 1
      view.dispatch({ selection: { anchor }, userEvent: 'select' })
      view.focus()
    }
    return el
  }
}

// Multi-line replacements must be provided before CodeMirror computes the viewport.
const preview = Decoration.mark({})

function editing(selection: EditorSelection, from: number, to: number) {
  return selection.ranges.some(r => r.from > from && r.to < to)
}

// Only previews containing an old or new cursor can switch to or from source.
function switchedPreview(previews: DecorationSet, before: EditorSelection, after: EditorSelection) {
  function left(previous: EditorSelection, next: EditorSelection) {
    return previous.ranges.some(range => {
      let changed = false
      previews.between(range.from, range.from, (from, to) => {
        if (range.from > from && range.to < to && !editing(next, from, to)) changed = true
      })
      return changed
    })
  }
  return left(before, after) || left(after, before)
}

const visualNodes = markdownQuery(
  'Image', 'HorizontalRule', 'Entity', 'HardBreak', 'Autolink', 'Blockquote',
  'FootnoteRef', 'FootnoteMark', 'LinkReference', 'InlineMath', 'DisplayMath', 'HTMLBlock', 'HTMLTag',
)

function render(state: EditorState) {
  const ranges: Range<Decoration>[] = []
  const atomic: Range<Decoration>[] = []
  const previews: Range<Decoration>[] = []
  const { doc } = state
  function replace(from: number, to: number, widget?: WidgetType) {
    if (from >= to) return
    const range = Decoration.replace({ widget }).range(from, to)
    ranges.push(range)
    atomic.push(range)
  }
  function line(at: number, cls: string) {
    ranges.push(Decoration.line({ class: cls }).range(doc.lineAt(at).from))
  }
  const tags: { tag: string; from: number; to: number }[] = []
  visualNodes(syntaxTree(state), n => {
    const { name, from, to } = n
    switch (name) {
      case 'Image': return false
      case 'HorizontalRule': {
        const end = to - Number(state.sliceDoc(to - 1, to) === '\r')
        replace(from, end, new Divider(end - from))
        return false
      }
      case 'Entity': {
        const raw = state.sliceDoc(from, to)
        const text = decodeHTMLStrict(raw)
        if (text !== raw) replace(from, to, new Label('cm-entity', text))
        return false
      }
      case 'HardBreak':
        replace(from, lineEnd(doc.lineAt(from)))
        return false
      case 'Autolink':
        for (const mark of n.node.getChildren('LinkMark')) replace(mark.from, mark.to)
        return false
      case 'Blockquote': {
        const first = doc.lineAt(from)
        const title = calloutTitle(state.sliceDoc(from, first.to), canEdit(state))
        if (!title) return
        const { type } = title
        const end = doc.lineAt(to).number
        for (let i = first.number; i <= end; i++) line(doc.line(i).from, 'cm-callout cm-callout-' + type)
        const start = first.from + first.text.indexOf('[!', from - first.from)
        replace(start, start + type.length + 3, title)
        return
      }
      case 'FootnoteRef': {
        const marker = footnoteMarker(state, state.sliceDoc(from + 2, to - 1).toLowerCase())
        if (marker) {
          // A pre-existing ] can complete a shorter label while the user is still typing.
          previews.push(preview.range(from, to))
          if (!editing(state.selection, from, to)) replace(from, to, marker)
        }
        return false
      }
      case 'FootnoteMark': {
        const definition = footnoteDefinition(state, from, to)
        if (!definition) return false
        const { id, note } = definition
        const last = doc.lineAt(note.end).number
        for (let i = doc.lineAt(from).number; i <= last; i++) line(doc.line(i).from, 'cm-footnote-definition')
        replace(from, note.body, new FootnoteMarker(note.number, 'definition'))
        if (note.uses.length) {
          // Allow long runs to wrap. A tab can span several spaces.
          const tail = doc.sliceString(Math.max(note.body, note.end - 24), note.end)
          const spaces = / +$|[ \t]{1,4}$/.exec(tail)?.[0].length ?? 0
          if (spaces) ranges.push(tailSpaces.range(note.end - spaces, note.end))
          const widget = new FootnoteMarker(note.number, 'return', id)
          ranges.push(Decoration.widget({ widget, side: 1 }).range(note.end))
        }
        return false
      }
      case 'LinkReference': {
        line(from, 'cm-reference-definition')
        const label = n.node.getChild('LinkLabel')
        const colon = n.node.getChild('LinkMark')
        if (label && colon && label.to === colon.from && doc.lineAt(label.from).number === doc.lineAt(colon.to).number) {
          replace(label.from, label.from + 1)
          replace(label.to - 1, colon.to, new Label('cm-reference-arrow', ' →'))
        }
        return false
      }
      case 'InlineMath': case 'DisplayMath':
        if (name === 'DisplayMath' && occupiesWholeLines(doc, from, to)) {
          // Whitespace outside a full-width widget would wrap to an extra line.
          replace(doc.lineAt(from).from, from)
          replace(to, lineEnd(doc.lineAt(to)))
        }
        replace(from, to, new Formula(state.sliceDoc(from, to), name === 'DisplayMath', canEdit(state)))
        return false
      case 'HTMLBlock': {
        previews.push(preview.range(from, to))
        if (!editing(state.selection, from, to)) replace(from, to, new HtmlPreview(state.sliceDoc(from, to)))
        return false
      }
      case 'HTMLTag': {
        const raw = state.sliceDoc(from, to)
        if (/^<br\s*\/?>$/i.test(raw) && n.node.parent?.name !== 'TableCell') {
          replace(from, to, new Label('cm-html-break', '\n'))
          return false
        }
        const match = /^<(\/?)([a-z]+)>$/i.exec(raw)
        const tag = match?.[2].toLowerCase()
        if (!match || !tag || !inlineTags.has(tag)) return
        if (!match[1]) tags.push({ tag, from, to })
        else {
          const open = tags.pop()
          if (!open || open.tag !== tag || open.to >= from || doc.lineAt(open.from).number !== doc.lineAt(from).number) return
          replace(open.from, open.to)
          replace(from, to)
          ranges.push(Decoration.mark({ tagName: tag }).range(open.to, from))
        }
        return false
      }
    }
  })
  return { decorations: Decoration.set(ranges, true), atomic: Decoration.set(atomic, true), previews: Decoration.set(previews) }
}

export const visualElements = StateField.define<ReturnType<typeof render>>({
  create: render,
  update(old, tr) {
    if (tr.reconfigured) return render(tr.state)
    if (tr.docChanged) {
      if (!unchangedSyntax(tr, visualNodes)) return render(tr.state)
    } else if (syntaxTree(tr.startState) !== syntaxTree(tr.state)) return render(tr.state)
    const previews = old.previews.map(tr.changes)
    if (previews.size && tr.selection &&
        switchedPreview(previews, tr.startState.selection.map(tr.changes), tr.selection)) return render(tr.state)
    if (!tr.docChanged) return old
    return { decorations: old.decorations.map(tr.changes), atomic: old.atomic.map(tr.changes), previews }
  },
  provide: field => [
    mathEditor,
    EditorView.decorations.compute([field, mathDraft], state =>
      previewMath(state.field(field).decorations, state)),
    EditorView.atomicRanges.of(view => view.state.field(field).atomic),
  ],
})

const tailSpaces = Decoration.mark({ class: 'cm-footnote-tail' })
const softBreak = Decoration.mark({ class: 'cm-footnote-break' })
// Include the last replacement even when no punctuation follows the citation.
const wordWithCitation = Decoration.mark({ class: 'cm-footnote-word', inclusiveEnd: true })
const citation = Decoration.mark({ class: 'cm-footnote-citation', inclusive: true })
const closing = /^[\p{Pe}\p{Pf}\p{Po}\p{Pd}]$/u
const maxPunctuation = 4 // Ellipsis and a closing quote.
const wordWindow = 24

// Use the actual hidden ranges so visible link destinations remain wrappable.
export function citationGroups(view: EditorView, inline: DecorationSet, spans: readonly InlineSpan[]) {
  const { atomic, previews } = view.state.field(visualElements)
  if (!previews.size) return { citations: Decoration.none, breaks: Decoration.none }
  const { doc } = view.state
  const groups: Range<Decoration>[] = []
  const breaks: Range<Decoration>[] = []
  const openings = new Set<number>()
  const codeEnds = new Set<number>()
  for (const span of spans) {
    openings.add(span.from)
    if (span.kind === 'code') codeEnds.add(span.end)
  }

  function group(from: number, to: number, textStart: number) {
    // Twelve wide letters can fill a narrow line. Give WebKit a break before
    // the last grapheme so the citation can't overflow the line.
    const tail = doc.sliceString(Math.max(textStart, from - wordWindow), from)
    const word = /\S{12,}$/.exec(tail)?.[0]
    if (word) {
      const line = doc.lineAt(from)
      const last = findClusterBreak(line.text, from - line.from, false)
      breaks.push(softBreak.range(line.from + last, from))
      // Prefer wrapping the whole word if it fits. Never start an outer
      // mark partway through inline code, which would split its padding.
      const start = from - word.length
      if (word.length < wordWindow && (start === textStart || !codeEnds.has(from))) {
        groups.push(wordWithCitation.range(start, to))
      }
    }
    groups.push(citation.range(from, to))
  }

  for (const part of view.visibleRanges) {
    let start = 0, end = -1, count = 0, punctuation = 0
    let textStart = part.from
    const it = RangeSet.iter([atomic, inline], part.from)
    while (it.value && it.from < part.to) {
      const { from, to, value } = it
      it.next()
      if (to <= part.from) continue
      const widget: WidgetType | undefined = value.spec.widget
      const reference = widget instanceof FootnoteMarker && widget.kind === 'reference'
      const entity = widget instanceof Label && widget.cls === 'cm-entity' && closing.test(widget.text)
      const formula = widget instanceof Formula && !widget.block
      const barrier = (widget && !reference && !entity) || openings.has(from)
      // Adjacent pairs stay together. Longer chains and punctuation runs may wrap.
      if (from > end || barrier || (reference && count === 2) || punctuation === maxPunctuation) {
        if (count) group(start, end, textStart)
        textStart = Math.max(part.from, end)
        start = from
        count = punctuation = 0
      }
      end = Math.max(end, to)
      if (barrier && !formula) {
        start = textStart = end
        continue
      }
      if (reference) count++
      if (entity) punctuation++
      // Stop before the next replacement. The "!" in an image and "&" in an
      // entity are syntax even though both also qualify as punctuation.
      if (!count) continue
      const stop = Math.min(it.value ? it.from : part.to, end + 2 * maxPunctuation)
      if (stop <= end) continue
      for (const char of doc.sliceString(end, stop)) {
        if (punctuation === maxPunctuation || !closing.test(char)) break
        punctuation++
        end += char.length
      }
    }
    if (count) group(start, end, textStart)
  }
  return { citations: Decoration.set(groups), breaks: Decoration.set(breaks) }
}
