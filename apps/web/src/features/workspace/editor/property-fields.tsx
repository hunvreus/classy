import { Button } from '@/components/ui/button'
import { PropertyYaml } from './property-yaml'
import { PropertyValueField } from './property-value-field'
import { usePropertyEdit, type FieldProps, type SavedProps } from './use-property-edit'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Combobox as Primitive } from '@base-ui/react/combobox'
import { Combobox, ComboboxContent, ComboboxItem, ComboboxList } from '@/components/ui/combobox'
import { Calendar, CalendarClock, CheckSquare, FileEmpty, FileImage, Hashtag, Link, List, Tag, TextFont } from '@/components/icons'
import type { PropertyEdit } from '@/lib/editor/property-session'
import { TypeMenu } from './type-menu'

const types = {
  text: { label: 'Text', icon: TextFont },
  number: { label: 'Number', icon: Hashtag },
  date: { label: 'Date', icon: Calendar },
  'datetime-local': { label: 'Date and time', icon: CalendarClock },
  checkbox: { label: 'Checkbox', icon: CheckSquare },
  list: { label: 'List', icon: List },
  tags: { label: 'Tags', icon: Tag },
  url: { label: 'URL', icon: Link },
  image: { label: 'Image', icon: FileImage },
  file: { label: 'File', icon: FileEmpty },
}

export function SavedProperty(props: SavedProps) {
  const { entry, session, measure } = props
  const { property } = entry
  const row = session ? { ...session.base, name: property.name } : property
  if (row.type === 'yaml') return <PropertyYaml measure={measure} name={row.name} value={row.raw} />
  return <>
    <PropertyFields key={session && !props.controls ? 'unsaved' : entry.version} row={row} {...props} />
    {session && (!props.controls
      ? <ReadOnlyEdit discard={() => props.edit({ kind: 'release', id: entry.id })} />
      : session.conflict && <Conflict {...props} session={session} />)}
  </>
}

export function ReadOnlyEdit({ discard }: { discard: () => void }) {
  return <div role="alert" data-property-conflict="" tabIndex={-1} className="col-span-full row-start-3 flex flex-wrap items-center gap-2 text-sm">
    This note is read-only. Your edit has not been saved.
    <Button variant="ghost" size="sm" onClick={discard}>Discard edit</Button>
  </div>
}

function Conflict({ entry, session, names, missing, canRestore, editable, save, edit }:
  SavedProps & { session: PropertyEdit }) {
  const { id, property } = entry
  const { pending, base } = session
  const target = pending && 'name' in pending ? pending.name : missing ? base.name : undefined
  const duplicate = !!target && (missing || target !== property.name) && names.has(target)
  function message() {
    if (duplicate) return 'Name already used.'
    if (missing) return canRestore ? 'Property removed or replaced elsewhere.' : 'Your edit is waiting for valid properties.'
    if (base.name === property.name) return 'Changed elsewhere to ' + (property.raw || '(empty)')
    return 'Renamed elsewhere to ' + property.name + ' (' + (property.raw || 'empty') + ')'
  }
  return <div role="alert" data-property-conflict="" tabIndex={-1} className="col-span-full row-start-3 flex flex-wrap items-center gap-2 text-sm">
    <span className="min-w-0 wrap-anywhere">{message()}</span>
    <Button variant="ghost" size="sm" onClick={() => edit({ kind: 'release', id })}>
      {missing ? 'Discard edit' : 'Use latest'}
    </Button>
    {pending && property.type !== 'yaml' && canRestore && <Button variant="outline" size="sm"
      disabled={!editable || duplicate} onClick={() => save(pending, missing ? 'restore' : 'keep')}>
      {missing ? 'Restore property' : 'Keep mine'}
    </Button>}
  </div>
}

export function PropertyFields(props: FieldProps) {
  const { type, changeType, available, typeDisabled, name, control } = usePropertyEdit(props)
  const label = 'row' in props ? 'Type of ' + props.row.name : 'Type of new property'
  return <>
    <TypeMenu label={label} options={types} value={type} available={available} disabled={typeDisabled} onChange={changeType} />
    <Tooltip {...name.tooltip}>
      {'draft' in props ? <Combobox<string> items={props.suggestions} inputValue={props.draft.name} openOnInputClick={false}
        onInputValueChange={(value, details) => { if (details.reason === 'input-change') name.set(value) }}
        onValueChange={value => { if (value) name.set(value, true) }}>
        <TooltipTrigger asChild><Primitive.Input {...name.field} aria-label="New property name" /></TooltipTrigger>
        <ComboboxContent anchor={name.field.ref} finalFocus={false} className="w-44 data-empty:hidden">
          <ComboboxList>{(item: string) => <ComboboxItem key={item} value={item}>{item}</ComboboxItem>}</ComboboxList>
        </ComboboxContent>
      </Combobox> : <TooltipTrigger asChild>
        <input key={name.saved.key} {...name.field} aria-label="Property name" defaultValue={name.saved.value}
          data-editing={name.saved.editing || undefined} onBlur={name.saved.blur} onInput={event => name.set(event.currentTarget.value)} />
      </TooltipTrigger>}
      <TooltipContent sideOffset={4}>{name.error}</TooltipContent>
    </Tooltip>
    <PropertyValueField control={control} files={props.files} revision={props.revision} />
  </>
}
