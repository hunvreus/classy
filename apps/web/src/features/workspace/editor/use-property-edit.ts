import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { focusValue, insideDraft, revealDraft } from '@/lib/editor/property-focus'
import { compatibleHint } from '@/lib/editor/property-hints'
import type { PropertyFiles } from '@/lib/editor/property-files'
import type { NewProperty, PropertyAction, PropertyChange, PropertyEdit, PropertyRow } from '@/lib/editor/property-session'
import { listType, validNumber, type EditableProperty, type PropertyType, type PropertyValue } from '@/lib/editor/property-values'

type Common = {
  files?: PropertyFiles
  revision: number
  names: Set<string>
  editable: boolean
}

export type SavedProps = Common & {
  entry: PropertyRow
  session?: PropertyEdit
  hint?: PropertyType
  controls: boolean
  focusValue: boolean
  missing: boolean
  canRestore: boolean
  edit: (action: PropertyAction) => void
  remember: (type: PropertyType) => void
  save: (change: PropertyChange, resolve?: 'keep' | 'restore') => boolean
  measure: () => void
}

type DraftProps = Common & {
  suggestions: string[]
  draft: NewProperty
  updateDraft: (value: Partial<Omit<NewProperty, 'request'>>) => void
  create: (name: string, value: PropertyValue, continuous: boolean, type?: PropertyType) => boolean
  cancel: () => void
}

type Existing = SavedProps & { row: EditableProperty }
export type FieldProps = Existing | DraftProps
export type PropertyControl = ReturnType<typeof usePropertyEdit>['control']

function usePropertyName(props: FieldProps, release: () => void, advance: () => void) {
  const { names, editable } = props
  const saved = 'row' in props ? props : undefined
  const session = saved?.session
  const row = saved?.row
  const key = row?.name ?? ''
  const conflict = !!session?.conflict
  const renaming = session?.type === 'name'
  const name = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)

  function validateName() {
    const value = name.current?.value.trim() ?? ''
    const message = !value ? 'Enter a name.' : value !== row?.name && names.has(value) ? 'Name already used.' : ''
    setError(message)
    setOpen(!!message)
    return message ? '' : value
  }

  function commitName() {
    const field = name.current
    if (!saved || !field || !editable) return
    if (field.value === saved.row.name) {
      if (!conflict || renaming) release()
      return
    }
    const next = validateName()
    if (next) saved.save({ name: next })
    else if (!conflict) {
      field.value = saved.row.name
      setError('')
      release()
    }
  }

  function nameKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    const field = event.currentTarget
    if (event.key === 'Escape') {
      if ('draft' in props) {
        if (field.getAttribute('aria-expanded') !== 'true') props.cancel()
      } else {
        field.value = key
        setError('')
        release()
        field.blur()
      }
    } else if ((event.key === 'Enter' && !field.hasAttribute('aria-activedescendant')) ||
        ('draft' in props && event.key === 'Tab' && !event.shiftKey)) {
      event.preventDefault()
      if (!validateName()) return
      if (conflict) field.blur()
      else focusValue(field)
    }
  }

  return {
    validate: validateName,
    field: {
      ref: name, placeholder: 'Name', className: 'cm-property-name', 'aria-invalid': !!error,
      disabled: !editable || (conflict && !renaming), onKeyDown: nameKey,
    },
    saved: {
      key: renaming ? session.base.name : key,
      value: renaming ? session.input : key,
      editing: renaming,
      blur: commitName,
    },
    set(value: string, selected = false) {
      setError('')
      if (selected) advance()
      if ('draft' in props) props.updateDraft({ name: value })
      else props.edit({ kind: 'input', id: props.entry.id, base: props.row, value: { type: 'name', input: value } })
    },
    error, tooltip: { open: !!error && open, onOpenChange: setOpen },
  }
}

// Controls handle their own gestures. Only the row decides whether a gesture
// creates a property, saves an existing one, or leaves the input pending.
export function usePropertyEdit(props: FieldProps) {
  const { names, editable } = props
  const saved = 'row' in props ? props : undefined
  const adding = 'draft' in props ? props : undefined
  const draft = adding?.draft
  const row = saved?.row
  const session = saved?.session
  const editing = session?.type
  const renaming = editing === 'name'
  const conflict = !!session?.conflict
  const key = row?.name ?? draft?.name.trim() ?? ''
  const text = typeof row?.value === 'string' ? row.value : ''
  const input = draft?.input ?? (renaming ? undefined : session?.input)
  const [choice, choose] = useState<PropertyType>()
  const selected = choice ?? draft?.type ?? (renaming ? undefined : editing) ?? saved?.hint ?? row?.type
  const type: PropertyType = selected === 'list' || selected === 'tags' ? listType(key) :
    selected ?? (key === 'tags' && !input?.includes('\n') ? 'tags' : 'text')

  const nextFocus = useRef<'name' | 'value' | null>(null)
  const name = usePropertyName(props, release, () => { nextFocus.current = 'value' })
  const field = name.field.ref
  useLayoutEffect(() => {
    if (draft && !draft.skipFocus && field.current) return revealDraft(field.current)
  }, [draft?.request])
  useLayoutEffect(() => { choose(undefined) }, [row?.type, row?.raw])
  // Focus the replacement control after the render that installed it.
  useLayoutEffect(() => {
    const target = nextFocus.current
    nextFocus.current = null
    if (target === 'name') field.current?.focus()
    else if (target === 'value' || saved?.focusValue) focusValue(field.current)
  }, [draft, choice, saved?.focusValue])

  function release() {
    if (saved) saved.edit({ kind: 'release', id: saved.entry.id })
    choose(undefined)
  }

  function dismiss() {
    if (adding) adding.updateDraft({ input: undefined })
    else if (!conflict) release()
  }

  function store(change: PropertyValue, continuous = false) {
    if (!editable) return false
    if (adding) {
      if (!change.value && change.type !== 'text') return false
      const key = name.validate()
      return !!key && adding.create(key, change, continuous, adding.draft.type)
    }
    const hint = choice || saved?.hint || change.value === '' || change.type === 'image' || change.type === 'file'
    if (!saved?.save({ value: change, hint: hint ? change.type : undefined })) return false
    choose(undefined)
    return true
  }

  function commit(value: string | string[], continuous = false) {
    if (!editable) return false
    if (type === 'tags' || type === 'list') {
      if (Array.isArray(value)) return store({ type, value })
      const items = Array.isArray(row?.value) ? row.value : []
      const item = value.trim()
      if (!item && adding) return store({ type, value: [] })
      if (!item || (type === 'tags' && items.includes(item))) {
        dismiss()
        return true
      }
      return store({ type, value: [...items, item] }, continuous)
    }
    if (Array.isArray(value)) return false
    if (type === 'number' && value && !validNumber(value)) {
      if (saved) dismiss()
      return false
    }
    if (saved) {
      const converting = type !== (saved.hint ?? saved.row.type)
      if (converting ? !value : !conflict && value === text) {
        release()
        return true
      }
    }
    return store({ type, value })
  }

  function changeType(next: PropertyType) {
    if (adding) {
      const fillName = next === 'tags' && !adding.draft.name && !names.has('tags')
      nextFocus.current = fillName || adding.draft.name ? 'value' : 'name'
      adding.updateDraft(fillName ? { type: next, name: 'tags' } : { type: next })
      return
    }
    if (!saved) return
    // Conversions must preserve the source until a valid replacement exists.
    if (!Array.isArray(saved.row.value)) {
      if (next === 'text') return store({ type: next, value: text })
      if (compatibleHint(saved.row, next)) return saved.remember(next)
      if (next === 'tags' || next === 'list') return store({ type: next, value: text ? [text] : [] })
      if (next === 'checkbox' && (!text || text === 'true' || text === 'false')) {
        return store({ type: next, value: String(text === 'true') })
      }
    }
    nextFocus.current = 'value'
    choose(next)
  }

  const disabled = !editable || (conflict && renaming)
  return {
    type, changeType, name,
    available(next: PropertyType) {
      if (next !== 'list' && next !== 'tags') return true
      return !(draft?.input ?? text).includes('\n') && (next === listType(key) || (!key && !names.has('tags')))
    },
    typeDisabled: !editable || conflict,
    control: {
      type, row, input, value: text,
      disabled,
      controls: saved?.controls ?? editable,
      begin: () => !adding || !!name.validate(),
      skipBlur: (target: EventTarget | null) => disabled || (!!adding && insideDraft(field.current, target)),
      onInput(input: string) {
        if ('draft' in props) props.updateDraft({ input })
        else props.edit({ kind: 'input', id: props.entry.id, base: props.row, value: { type, input } })
      },
      onChange: commit,
      onCancel: adding?.cancel ?? release,
      onDismiss: dismiss,
    },
  }
}
