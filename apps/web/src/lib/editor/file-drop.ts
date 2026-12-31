import { lineEnd } from './line-endings'
import type { EditorState, Text } from '@codemirror/state'
import { closeHoverTooltips, ViewPlugin, type EditorView } from '@codemirror/view'
import { embedAt, hoverImage } from './file-embed'
import { canEdit } from './helpers'
import { renderedTableAt } from './live-tables'
import { propertySession } from './property-session'
import type { TargetRange } from './inline-actions'
import { workspaceFileType } from '@/lib/workspace/file-types'

const embedType = 'application/x-classy-embed'

type DropActions = {
  enabled: boolean
  upload: (view: EditorView, files: File[], position: number) => void
  workspaceLink: (id: string) => string | undefined
}

export function dropText(state: EditorState, position: number, markdown: string) {
  const grid = renderedTableAt(state, position)
  if (grid?.from === position) return markdown + '\n\n'
  if (grid?.to === position) return '\n\n' + markdown
  const { doc } = state
  const line = doc.lineAt(position)
  const end = lineEnd(line)
  const before = position > line.from ? '\n' : ''
  const after = position < end ? '\n' : ''
  return before + markdown + after
}

export function moveEmbed(state: EditorState, source: TargetRange, position: number) {
  const { doc } = state
  const line = doc.lineAt(source.from)
  let { from, to } = source
  const end = lineEnd(line)
  // Remove the line break only when the embed occupied its own line.
  if (from === line.from && to === end) {
    const previous = line.number > 1 ? doc.line(line.number - 1) : null
    const previousEnd = previous ? lineEnd(previous) : 0
    if (position >= previousEnd && position <= line.to + 1) return null
    if (line.number < doc.lines) to = line.to + 1
    else from = previousEnd
  }
  if (position >= from && position <= to) return null
  const insert = dropText(state, position, doc.sliceString(source.from, source.to))
  return [{ from, to }, { from: position, insert }]
}

function destination(view: EditorView, y: number) {
  const height = y - view.documentTop
  const block = view.lineBlockAtHeight(height)
  // Use the same outer edge for the indicator and the actual insertion.
  const table = renderedTableAt(view.state, block.from)
  if (table) {
    const top = view.lineBlockAt(table.from).top
    const bottom = view.lineBlockAt(table.to).bottom
    const below = height > (top + bottom) / 2
    return { position: below ? table.to : table.from, top: view.documentTop + (below ? bottom : top) }
  }
  const header = view.state.field(propertySession, false)?.header
  if (header && block.from === 0 && block.to === header.end)
    return { position: header.length, top: view.documentTop + block.bottom }
  const below = height > block.top + block.height / 2
  const line = view.state.doc.lineAt(below ? block.to : block.from)
  return {
    position: below ? lineEnd(line) : line.from,
    top: view.documentTop + (below ? block.bottom : block.top),
  }
}

// Capture on the scroller since CodeMirror widgets normally ignore DOM events.
// Leave text drags to CodeMirror and its standard drop cursor.
export function fileDrops(actions: DropActions) {
  return ViewPlugin.define(view => {
    const scroller = view.scrollDOM
    const controller = new AbortController()
    const capture = { capture: true, signal: controller.signal }
    const line = document.createElement('div')
    line.className = 'cm-file-drop-line'
    let source: (TargetRange & { doc: Text }) | undefined
    function clear() {
      source = undefined
      line.remove()
    }
    scroller.addEventListener('dragstart', event => {
      if (!event.dataTransfer || !canEdit(view.state) || !(event.target instanceof Element)) return
      const wrapper = event.target.closest<HTMLElement>('.cm-image-embed, .cm-file-embed')
      if (!wrapper || event.target.closest('.cm-embed-tools')) return
      const range = embedAt(view, wrapper)
      if (!range) return
      source = { ...range, doc: view.state.doc }
      event.stopPropagation()
      event.dataTransfer.setData(embedType, 'move')
      event.dataTransfer.effectAllowed = 'move'
      view.dispatch({ effects: [hoverImage.of(null), closeHoverTooltips] })
    }, capture)

    function handle(event: DragEvent) {
      const data = event.dataTransfer
      if (!data) return
      const moving = data.types.includes(embedType)
      const workspace = data.types.includes(workspaceFileType)
      if (!moving && !workspace && !data.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      if (!actions.enabled || !canEdit(view.state) || (moving && source?.doc !== view.state.doc)) {
        data.dropEffect = 'none'
        clear()
        return
      }
      const { top, position } = destination(view, event.clientY)
      if (event.type === 'dragover') {
        data.dropEffect = moving ? 'move' : 'copy'
        const bounds = scroller.getBoundingClientRect()
        const content = view.contentDOM.getBoundingClientRect()
        line.style.left = content.left - bounds.left + scroller.scrollLeft + 'px'
        line.style.width = content.width + 'px'
        line.style.top = top - bounds.top + scroller.scrollTop - 1 + 'px'
        if (!line.isConnected) scroller.append(line)
        return
      }
      const origin = source
      clear()
      if (moving && origin) {
        const changes = moveEmbed(view.state, origin, position)
        if (changes) view.dispatch({ changes, userEvent: 'input.drop' })
      } else if (workspace) {
        const link = actions.workspaceLink(data.getData(workspaceFileType))
        if (link) view.dispatch({ changes: { from: position, insert: dropText(view.state, position, link) }, userEvent: 'input.drop' })
      } else {
        actions.upload(view, Array.from(data.files), position)
      }
    }
    scroller.addEventListener('dragover', handle, capture)
    scroller.addEventListener('drop', handle, capture)
    scroller.addEventListener('dragleave', event => {
      if (!(event.relatedTarget instanceof Node) || !scroller.contains(event.relatedTarget)) line.remove()
    }, capture)
    scroller.addEventListener('dragend', clear, capture)
    return { destroy() { controller.abort(); clear() } }
  })
}
