import { DatePicker } from '@/components/date-picker'
import { X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import type { PropertyFiles } from '@/lib/editor/property-files'
import { focusValue } from '@/lib/editor/property-focus'
import { validNumber } from '@/lib/editor/property-values'
import { PropertyReference } from './property-reference'
import type { PropertyControl } from './use-property-edit'

const nativeSizing = globalThis.CSS?.supports?.('field-sizing', 'content')

type Props = {
  control: PropertyControl
  files?: PropertyFiles
  revision: number
}

export function PropertyValueField({ control, files, revision }: Props) {
  const { type, row, input, value, controls, ...events } = control
  const { disabled, onInput, skipBlur, onChange, onCancel, onDismiss } = events
  const reference = type === 'image' || type === 'file' || type === 'url'
  const label = row?.name ?? 'New property value'

  function render() {
    if (type === 'date' || type === 'datetime-local') {
      return <DatePicker {...events} label={label} value={value} withTime={type === 'datetime-local'} initialInput={input} />
    }
    if (reference) {
      return <PropertyReference key={type + row?.raw} {...events} files={files} revision={revision}
        type={type} value={value} initialInput={input} label={label} />
    }
    if (type === 'checkbox') {
      const checked = (input ?? value) === 'true'
      return <Checkbox className="mx-1.5" aria-label={label} disabled={disabled} checked={checked}
        onBlur={event => {
          if (skipBlur(event.relatedTarget)) return
          if (row) onDismiss()
          else if (input === 'true' || input === 'false') onChange(input)
        }}
        onKeyDown={event => {
          if (event.key === 'Escape') onCancel()
          if (event.key === 'Enter') onChange(String(checked))
        }}
        onCheckedChange={next => {
          const value = String(next === true)
          if (!row) onInput(value)
          onChange(value)
        }} />
    }
    return <TextInput control={control} label={label} />
  }

  return <div className="cm-property-value" data-reference={reference || undefined}
    data-mirror={!nativeSizing && (type === 'text' || reference) ? input ?? value : undefined}
    data-editing={input !== undefined || undefined}>{render()}</div>
}

function TextInput({ control, label }: { control: PropertyControl; label: string }) {
  const { type, value, row, input, disabled, controls, onInput, onChange, onCancel, skipBlur } = control
  const list = type === 'list' || type === 'tags'
  const items = Array.isArray(row?.value) ? row.value : []
  // A single-line input silently joins lines, which can turn prose into a valid number.
  const initial = list || (type === 'number' && value.includes('\n')) ? '' : value
  const displayed = type === 'number' && input?.includes('\n') ? '' : input ?? initial
  const Field = type === 'text' ? 'textarea' : 'input'

  function commit(field: HTMLInputElement | HTMLTextAreaElement, continuous = false) {
    if (onChange(field.value, continuous)) {
      if (list) field.value = ''
    } else if (row && type === 'number' && !validNumber(field.value)) {
      field.value = initial
    }
  }

  return <>
    {list && items.map((item, i) => <span key={i}>{item}
      {controls && <Button type="button" variant="ghost" size="icon-xs" className="size-5 text-muted-foreground" disabled={disabled} aria-label={'Remove ' + item}
        onMouseDown={event => event.preventDefault()} onClick={event => {
          onChange(items.filter((_, index) => index !== i))
          focusValue(event.currentTarget)
        }}><X className="size-3" /></Button>}
    </span>)}
    <Field key={list ? 'chips' : type + value}
      aria-label={list && row ? 'Add to ' + row.name : label}
      disabled={disabled} {...(Field === 'textarea' ? { rows: 1 } : { type: 'text', inputMode: list ? 'text' as const : 'decimal' as const })}
      defaultValue={displayed} placeholder={list ? '+ Add' : 'Value'}
      aria-invalid={type === 'number' && !!displayed && !validNumber(displayed)}
      onInput={event => onInput(event.currentTarget.value)}
      onBlur={event => {
        if (!skipBlur(event.relatedTarget)) commit(event.currentTarget)
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        const field = event.currentTarget
        if (event.key === 'Escape') {
          event.preventDefault()
          field.value = initial
          onCancel()
        } else if (list && event.key === 'Backspace' && !field.value && items.length) {
          event.preventDefault()
          onChange(items.slice(0, -1))
        } else if (event.key === 'Enter' && !(type === 'text' && event.shiftKey)) {
          event.preventDefault()
          if (list) commit(field, true)
          else field.blur()
        }
      }} />
  </>
}
