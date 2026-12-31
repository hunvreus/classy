import { lineEnd } from './line-endings'
import { calloutTitle } from '@/features/workspace/editor/callout'
import { mathEditor } from '@/features/workspace/editor/math-editor'
import { syntaxTree } from '@codemirror/language'
import { StateField, type EditorSelection, type EditorState, type Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { decodeHTMLStrict } from 'entities'
import { Parser } from 'htmlparser2'
import { canEdit, markdownQuery, occupiesWholeLines } from './helpers'
import { FootnoteMarker, footnoteMarker } from './footnotes'
import { Formula, mathBoundaryInput, mathDraft, previewMath } from './math'
import { references } from './references'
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
        if (marker) replace(from, to, marker)
        return false
      }
      case 'FootnoteMark': {
        const id = state.sliceDoc(from + 2, to - 2).toLowerCase()
        const note = references(state).notes.get(id)
        if (!note || note.definition !== from) return false
        line(from, 'cm-footnote-definition')
        replace(from, to, new FootnoteMarker(note.number, 'definition', note.uses.length ? id : undefined))
        if (note.uses.length) {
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
    mathDraft, mathEditor, mathBoundaryInput,
    EditorView.decorations.compute([field, mathDraft], state =>
      previewMath(state.field(field).decorations, state)),
    EditorView.atomicRanges.of(view => view.state.field(field).atomic),
  ],
})
