import { WidgetType, type EditorView } from '@codemirror/view'
import { AlertCircle, Bulb, InfoCircle, MessageSquareWarning, TriangleAlert } from '@/components/icons'
import { canEdit } from '@/lib/editor/helpers'
import { TypeMenu } from './type-menu'
import { destroyWidget, renderWidget } from './widget-root'

const options = {
  NOTE: { label: 'Note', icon: InfoCircle },
  TIP: { label: 'Tip', icon: Bulb },
  IMPORTANT: { label: 'Important', icon: MessageSquareWarning },
  WARNING: { label: 'Warning', icon: TriangleAlert },
  CAUTION: { label: 'Caution', icon: AlertCircle },
}
type Kind = keyof typeof options

export function calloutTitle(line: string, editable: boolean) {
  const match = /^>[ \t]*\[!(\w+)\](?=\s|$)(.*)/.exec(line)
  const type = match?.[1].toUpperCase()
  if (!match || !type || !Object.hasOwn(options, type)) return
  return new Callout(type as Kind, editable, !!match[2].trim())
}

class Callout extends WidgetType {
  constructor(readonly type: Kind, readonly editable: boolean, readonly custom: boolean) { super() }
  eq(other: Callout) {
    return other.type === this.type && other.editable === this.editable && other.custom === this.custom
  }
  toDOM(view: EditorView) {
    const host = document.createElement('span')
    host.className = 'cm-callout-kind'
    renderWidget(host, <TypeMenu options={options} label="Callout type" value={this.type}
      showLabel customTitle={this.custom} disabled={!this.editable} onChange={insert => {
        if (!host.isConnected || !canEdit(view.state)) return
        const from = view.posAtDOM(host) + 2
        const to = from + this.type.length
        if (view.state.sliceDoc(from, to).toUpperCase() !== this.type) return
        view.dispatch({ changes: { from, to, insert }, userEvent: 'input.format' })
        view.focus()
      }} />)
    return host
  }
  destroy = destroyWidget
}
