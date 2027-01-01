import { canEdit } from './helpers'
import { Prec, StateEffect, type EditorState, type StateField } from '@codemirror/state'
import { EditorView, keymap, showTooltip, type TooltipView } from '@codemirror/view'
import { Ban, Loader2, type IconComponent } from '@/components/icons'
import { editorIcon } from './icon'

type Item = { label: string; icon: IconComponent; description?: string; footer?: boolean }
type Menu = { selected: number; empty?: string; loading?: boolean }
type Options<T extends Menu> = {
  field: StateField<T | null>
  position: (menu: T) => number
  items: (state: EditorState, menu: T) => Item[]
  apply: (view: EditorView, menu: T, index: number) => boolean
}

const labels = { slash: 'Commands', wikilink: 'Workspace links', footnote: 'Footnotes' }
let menuId = 0

// Each trigger owns its matching rules and effects. Rendering, keyboard navigation
// and pointer activation always read the current field, even after a remote edit.
export function suggestionMenu<T extends Menu>(name: keyof typeof labels) {
  const closeMenu = StateEffect.define<null>()
  const moveSelection = StateEffect.define<number>()

  function extension({ field, position, items, apply }: Options<T>) {
    const id = `cm-${name}-${++menuId}`
    function run(view: EditorView, effect: StateEffect<unknown>) {
      if (!view.state.field(field, false)) return false
      view.dispatch({ effects: effect })
      return true
    }
    function choose(view: EditorView, index?: number) {
      const menu = view.state.field(field, false)
      return menu && canEdit(view.state) ? apply(view, menu, index ?? menu.selected) : false
    }
    function create(view: EditorView): TooltipView {
      const dom = document.createElement('div')
      const prefix = name === 'slash' ? 'cm-slashMenu' : 'cm-referenceMenu'
      dom.className = prefix
      dom.id = id
      dom.setAttribute('role', 'listbox')
      dom.setAttribute('aria-label', labels[name])
      dom.onmousedown = event => event.preventDefault()
      const list = document.createElement('div')
      list.className = 'cm-suggestionList'
      const separator = document.createElement('div')
      separator.className = 'cm-suggestionSeparator'
      let rows: HTMLElement[] = []
      let previous: Item[] | undefined
      function row(item: Item, index?: number) {
        const option = document.createElement('div')
        option.className = prefix + (index == null ? 'Empty' : 'Item')
        if (index != null) {
          option.id = id + '-' + index
          option.setAttribute('role', 'option')
          // A menu may open or change under a stationary pointer. Only real
          // pointer movement should override the keyboard selection.
          option.onpointermove = event => {
            if (!event.movementX && !event.movementY) return
            const menu = view.state.field(field, false)
            if (menu && menu.selected !== index) run(view, moveSelection.of(index - menu.selected))
          }
          option.onclick = () => choose(view, index)
        }
        const icon = document.createElement('span')
        icon.className = prefix + 'Icon'
        icon.append(editorIcon(item.icon, 'size-4'))
        const label = document.createElement('span')
        label.className = prefix + 'Label'
        label.textContent = item.label
        option.append(icon)
        if (item.description) {
          const content = document.createElement('span')
          content.className = prefix + 'Content'
          const path = document.createElement('span')
          path.className = prefix + 'Path'
          path.textContent = item.description
          content.append(label, path)
          option.append(content)
        } else option.append(label)
        return option
      }
      function update() {
        const menu = view.state.field(field, false)
        if (!menu) return
        const options = items(view.state, menu)
        if (!previous || !options.length || previous.length !== options.length || options.some((item, index) => {
          const old = previous?.[index]
          return old?.label !== item.label || old.description !== item.description || old.icon !== item.icon || old.footer !== item.footer
        })) {
          previous = options
          rows = options.map(row)
          list.replaceChildren(...rows)
          dom.replaceChildren(list)
          if (options.at(-1)?.footer) {
            if (rows.length > 1) dom.append(separator)
            dom.append(rows[rows.length - 1])
          }
          if (!rows.length) list.append(row({ label: menu.empty ?? 'No results', icon: menu.loading ? Loader2 : Ban }))
        }
        for (const [index, child] of rows.entries())
          child.setAttribute('aria-selected', String(index === menu.selected))
        const active = rows[menu.selected]
        if (active?.parentElement === list) {
          const bottom = active.offsetTop + active.offsetHeight
          if (active.offsetTop < list.scrollTop) list.scrollTop = active.offsetTop
          else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
        }
      }
      update()
      return { dom, update }
    }
    return [
      field,
      EditorView.contentAttributes.compute([field], state => {
        const menu = state.field(field)
        if (!menu) return {}
        const attrs: Record<string, string> = { 'aria-controls': id, 'aria-autocomplete': 'list', 'aria-haspopup': 'listbox' }
        if (items(state, menu)[menu.selected]) attrs['aria-activedescendant'] = id + '-' + menu.selected
        return attrs
      }),
      showTooltip.from(field, menu => menu ? { pos: position(menu), create } : null),
      EditorView.domEventHandlers({
        blur(_, view) {
          run(view, closeMenu.of(null))
          return false
        },
      }),
      Prec.highest(keymap.of([
        { key: 'ArrowUp', run: view => run(view, moveSelection.of(-1)) },
        { key: 'ArrowDown', run: view => run(view, moveSelection.of(1)) },
        { key: 'Enter', run: view => choose(view) },
        { key: 'Escape', run: view => run(view, closeMenu.of(null)) },
      ])),
    ]
  }
  return { closeMenu, moveSelection, extension }
}
