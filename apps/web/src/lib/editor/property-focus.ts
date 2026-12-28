// All entry points (keyboard, new rows, conversions and interrupted commits)
// must agree on the primary input, including for compound and portaled fields.
const valueSelector = '.cm-property-value :is(input[type=text], textarea, [role=checkbox]):enabled'

export function focusRow(row: Element | null, part: 'name' | 'value' = 'value') {
  if (!row) return false
  const value = part === 'value' && row.querySelector<HTMLElement>(valueSelector)
  const field = value || row.querySelector<HTMLElement>('.cm-property-yaml button, .cm-property-name:enabled')
  field?.focus()
  return !!field
}

export function focusValue(from: Element | null) {
  from?.closest('.cm-property-row')?.querySelector<HTMLElement>(valueSelector)?.focus()
}

export function focusPendingProperty(host: Element) {
  const conflict = host.querySelector<HTMLElement>('[data-property-conflict]')
  if (conflict) return conflict.focus()
  const pending = host.querySelector<HTMLElement>('.cm-property-row:not([data-draft]) [data-editing]')
  if (pending?.matches('.cm-property-name')) pending.focus()
  else focusValue(pending)
}

export function revealDraft(input: HTMLInputElement) {
  input.focus({ preventScroll: true })
  // Reveal the new row after CodeMirror restores its scroll snapshot.
  const frame = requestAnimationFrame(() => {
    if (input.matches(':focus')) input.closest('.cm-property-row')?.scrollIntoView?.({ block: 'nearest' })
  })
  return () => cancelAnimationFrame(frame)
}

export function insideDraft(name: HTMLInputElement | null, target: EventTarget | null) {
  return !name?.value.trim() || target === name ||
    target instanceof Element && !!target.closest('.cm-property-type, .cm-property-actions, [role=menu], [data-property-picker]') ||
    !!name.closest('.cm-property-row')?.querySelector('.cm-property-actions[data-state=open]')
}

export function navigateProperties(host: HTMLElement, event: KeyboardEvent) {
  const input = event.target
  if (!(input instanceof HTMLElement) || event.defaultPrevented || event.isComposing ||
      event.altKey || event.ctrlKey || event.metaKey) return
  // The contenteditable precedes its controls in DOM tab order. Let reverse
  // tabbing from the title leave the editor instead of cycling back in.
  if (event.key === 'Tab' && event.shiftKey && input.matches('.cm-property-title')) {
    return 'before'
  }
  if (event.shiftKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
  const up = event.key === 'ArrowUp'
  const row = input.closest('.cm-property-row')
  if (row && !input.matches(valueSelector + ', .cm-property-name, .cm-property-yaml button')) return
  if (input instanceof HTMLTextAreaElement && (input.selectionStart !== input.selectionEnd ||
      input.scrollHeight > input.clientHeight || input.clientHeight > parseFloat(getComputedStyle(input).lineHeight) * 1.5)) {
    if (up ? input.selectionStart !== 0 : input.selectionEnd !== input.value.length) return
  }
  if (input.matches('[role=combobox]')) return
  const adjacent = up ? (row ?? input).previousElementSibling : (row ?? input).nextElementSibling
  const next = adjacent?.matches('.cm-property-rows')
    ? (up ? adjacent.lastElementChild : adjacent.firstElementChild)
    : adjacent
  event.preventDefault()
  if (next?.matches('.cm-property-row') && focusRow(next, input.matches('.cm-property-name') ? 'name' : 'value')) return
  if (up) host.querySelector<HTMLButtonElement>('.cm-property-title')?.focus()
  else return 'body'
}
