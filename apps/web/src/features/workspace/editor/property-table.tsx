import type { EditorView } from '@codemirror/view'
import { focusPendingProperty } from '@/lib/editor/property-focus'
import { propertyActions } from '@/lib/editor/property-commands'
import { compatibleHint, loadHints, saveHints } from '@/lib/editor/property-hints'
import { Button } from '@/components/ui/button'
import type { PropertyFiles } from '@/lib/editor/property-files'
import { PropertyFields, ReadOnlyEdit, SavedProperty } from './property-fields'
import { TooltipProvider } from '@/components/ui/tooltip'
import { dragProperty } from './property-drag'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, Ellipsis, Grip, Plus, Trash2 } from '@/components/icons'
import type { PropertyEdit, PropertyRow, PropertySession } from '@/lib/editor/property-session'
import type { PropertyType } from '@/lib/editor/property-values'
import { renderWidget } from './widget-root'

export type PropertyTableData = Pick<PropertySession, 'header' | 'rows' | 'edits' | 'draft'> & {
  document?: string
  revision: number
  files?: PropertyFiles
  editable: boolean
  controls: boolean
}

export function mountProperties(host: HTMLElement, view: EditorView, data: PropertyTableData) {
  renderWidget(host, <PropertyTable key={data.document} host={host} view={view} data={data} />)
}

function PropertyTable({ host, view, data }: { host: HTMLElement; view: EditorView; data: PropertyTableData }) {
  const { rows, edits, header, editable, controls, draft } = data
  const actions = useMemo(() => propertyActions(view, host, header, draft?.request), [view, host, header, draft?.request])
  const [hints, setHints] = useState(() => loadHints(data.document))
  useLayoutEffect(() => {
    if (!rows || !editable || !header || !hints.size) return
    const next = new Map(hints)
    const active = new Map(rows.map(({ property }) => [property.name, property]))
    for (const [name, type] of hints) {
      const row = active.get(name)
      if (!row || !compatibleHint(row, type)) next.delete(name)
    }
    if (next.size !== hints.size) {
      saveHints(data.document, next)
      setHints(next)
    }
  }, [rows, hints, editable, header, data.document])

  const remember = useCallback((name: string, type?: PropertyType, previous = name) => {
    const next = new Map(hints)
    next.delete(previous)
    if (type) next.set(name, type)
    saveHints(data.document, next)
    setHints(next)
  }, [hints, data.document])
  const [collapsed, collapse] = useState(false)
  const focusAfterCreate = useRef<string | null>(null)
  const known = useRef(new Set(['title', 'tags', 'aliases', 'status', 'date']))
  const names = useMemo(() => new Set(rows?.map(({ property }) => property.name)), [rows])
  const suggestions = [...known.current].filter(name => !names.has(name))
  useLayoutEffect(() => {
    if (draft || edits.size) collapse(false)
  }, [draft, edits])
  useLayoutEffect(() => {
    rows?.forEach(({ property }) => known.current.add(property.name))
  }, [rows])
  useLayoutEffect(() => {
    actions.measure()
    if (!draft) focusAfterCreate.current = null
  })

  // Keep disconnected inputs mounted and recoverable. They have no writable
  // span until the key returns or the user explicitly restores the property.
  const visible = rows ? [...rows] : []
  const ids = new Set(visible.map(row => row.id))
  for (const [id, edit] of edits) {
    if (!ids.has(id)) visible.push({ id, version: 0, property: edit.base })
  }
  const conflict = !controls ? !!draft || !!edits.size : [...edits.values()].some(edit => edit.conflict)

  return <TooltipProvider>
    <Button type="button" variant="ghost" size="sm" className="cm-property-title mb-1.5 text-muted-foreground aria-expanded:not-hover:bg-transparent aria-expanded:not-hover:text-muted-foreground" aria-label="Properties" aria-expanded={!collapsed}
      onClick={() => {
        if (conflict) focusPendingProperty(host)
        else collapse(!collapsed)
      }}>Properties{rows?.length ? ' (' + rows.length + ')' : ''}<ChevronDown data-icon="inline-end" /></Button>
    {!collapsed && <>
      <div className="cm-property-rows border-t empty:hidden">
        {visible.map((entry, index) => <SavedRow key={entry.id}
          entry={entry} index={index} rows={rows} session={edits.get(entry.id)}
          hint={compatibleHint(entry.property, hints.get(entry.property.name))}
          focusValue={focusAfterCreate.current === entry.property.name}
          files={data.files} revision={data.revision} controls={controls} editable={editable}
          names={names} remember={remember} actions={actions} />)}
        {draft && <div className="cm-property-row" data-draft="">
          <button type="button" disabled className="cm-property-grip" aria-label="Reorder new property"><Grip className="size-4" /></button>
          <PropertyFields draft={draft} updateDraft={actions.updateDraft} files={data.files} revision={data.revision}
            editable={editable} names={names} suggestions={suggestions} cancel={actions.cancel}
            create={(name, value, continuous, type) => {
              if (!actions.write({ kind: 'create', name, value, request: draft.request })) return false
              if (continuous) focusAfterCreate.current = name
              if (type) remember(name, type)
              return true
            }} />
          {!controls && <ReadOnlyEdit discard={actions.cancel} />}
          {editable && <RowActions name="new property" remove={actions.cancel} />}
        </div>}
      </div>
      {rows && controls && <Button type="button" variant="ghost" size="sm" disabled={!editable} className="cm-property-add mt-1.5 text-muted-foreground" aria-label="Add property" onClick={actions.add}>
        <Plus data-icon="inline-start" /> Add property
      </Button>}
      {!rows && <><pre>{header?.source}</pre>
        <p>Edit these properties in Markdown mode.{conflict && ' Copy any edits you want to keep, then discard pending edits to switch modes.'}</p>
      </>}
    </>}
  </TooltipProvider>
}

type RowProps = Pick<PropertyTableData, 'rows' | 'controls' | 'editable' | 'files' | 'revision'> & {
  entry: PropertyRow
  index: number
  session?: PropertyEdit
  hint?: PropertyType
  focusValue: boolean
  names: Set<string>
  remember: (name: string, type?: PropertyType, previous?: string) => void
  actions: ReturnType<typeof propertyActions>
}

// The session replaces only the active edit as the user types. Leave the
// other rows' pickers, file resolvers and menus alone until their inputs change.
const SavedRow = memo(function SavedRow({ entry, index, rows, actions, remember, ...fields }: RowProps) {
  const { property } = entry
  const { name } = property
  const { controls, editable, hint, session } = fields
  const missing = !rows || index >= rows.length
  const order = missing ? [] : rows
  function move(target: number) {
    if (order[target] && target !== index) actions.write({ kind: 'move', row: entry, target: order[target] })
  }
  return <div className="cm-property-row" data-missing={missing || undefined}>
    {controls && <button type="button" className="cm-property-grip" disabled={!editable || order.length < 2}
      aria-label={'Reorder ' + name}
      onPointerDown={event => dragProperty(event, move)}
      onKeyDown={event => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        event.preventDefault()
        move(index + (event.key === 'ArrowUp' ? -1 : 1))
      }}><Grip className="size-4" /></button>}
    <SavedProperty {...fields} entry={entry} missing={missing} canRestore={!!rows}
      measure={actions.measure} edit={actions.edit} remember={type => remember(name, type)}
      save={(change, resolve) => {
        if (!actions.write({ kind: 'save', row: entry, change, resolve })) return false
        if ('name' in change) remember(change.name, hint, name)
        else if (change.hint || hint) remember(name, change.hint)
        return true
      }} />
    {editable && !session?.conflict && <RowActions name={name}
      remove={property.type === 'yaml' ? undefined : () => {
        if (actions.write({ kind: 'remove', row: entry })) remember(name)
      }}
      up={index ? () => move(index - 1) : undefined}
      down={index < order.length - 1 ? () => move(index + 1) : undefined} />}
  </div>
})

function RowActions({ name, up, down, remove }: {
  name: string
  up?: () => void
  down?: () => void
  remove?: () => void
}) {
  return <DropdownMenu modal={false}>
    <DropdownMenuTrigger asChild>
      <Button type="button" variant="ghost" size="icon-sm" className="cm-property-actions text-muted-foreground" aria-label={'Actions for ' + name}>
        <Ellipsis />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-44">
      <DropdownMenuItem disabled={!up} onSelect={up}><ArrowUp />Move up</DropdownMenuItem>
      <DropdownMenuItem disabled={!down} onSelect={down}><ArrowDown />Move down</DropdownMenuItem>
      {remove && <><DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={remove}><Trash2 />Remove property</DropdownMenuItem></>}
    </DropdownMenuContent>
  </DropdownMenu>
}
