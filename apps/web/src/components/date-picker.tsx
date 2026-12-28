import { format } from 'date-fns'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { dayOf } from '@/lib/calendar-date'
import { Calendar } from '@/components/ui/calendar'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'

type Props = {
  label: string
  value: string
  withTime: boolean
  disabled: boolean
  initialInput?: string
  onInput: (value: string) => void
  skipBlur: (target: EventTarget | null) => boolean
  onChange: (value: string) => boolean
  onDismiss: () => void
  onCancel: () => void
}

export function DatePicker({ label, value, withTime, disabled, initialInput, onInput, skipBlur, onChange, onDismiss, onCancel }: Props) {
  const [rawDay, rawTime] = value.split('T')
  const day = dayOf(rawDay) ? rawDay : ''
  const time = day && rawTime ? rawTime : '00:00'
  const [open, setOpen] = useState(false)
  const [draftDay, draftTime] = initialInput?.split('T') ?? []
  const [text, setText] = useState(draftDay ?? day)
  const calendarId = useId()
  const input = useRef<HTMLInputElement>(null)
  const calendar = useRef<HTMLDivElement>(null)
  const clock = useRef<HTMLInputElement>(null)
  const confirming = useRef(false)
  const settled = useRef(false)
  const selected = dayOf(text)
  const [month, setMonth] = useState<Date>()

  function showCalendar() {
    if (open) return
    setMonth(selected ?? new Date())
    setOpen(true)
  }

  function closeCalendar() {
    input.current?.focus({ preventScroll: true })
    setOpen(false)
  }

  const saved = useRef(value)
  useLayoutEffect(() => {
    if (value === saved.current) return
    saved.current = value
    setText(day)
    if (clock.current) clock.current.value = time
  }, [value, day, time])

  function formatInput(next: string, nextTime = clock.current?.value ?? time) {
    return withTime ? next + 'T' + nextTime : next
  }

  function save(next: string, explicit = confirming.current) {
    if (settled.current && !explicit) return
    settled.current = true
    const nextTime = clock.current?.value ?? time
    if ((!explicit && next === day && nextTime === time) || (next && (!dayOf(next) || !nextTime)) || (!next && !day)) {
      setText(day)
      if (clock.current) clock.current.value = time
      onDismiss()
      return
    }
    settled.current = onChange(next ? formatInput(next, nextTime) : '')
  }

  function leave(target: EventTarget | null) {
    if (target && (target === input.current || target === clock.current)) return
    if (target instanceof Node && calendar.current?.contains(target)) return
    setOpen(false)
    if (!skipBlur(target)) save(text)
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.altKey && event.key === 'ArrowDown' && event.currentTarget === input.current) {
      event.preventDefault()
      showCalendar()
      requestAnimationFrame(() => calendar.current?.querySelector<HTMLElement>('[data-day][tabindex="0"]')?.focus())
    } else if (event.key === 'Escape') {
      event.preventDefault()
      if (clock.current) clock.current.value = time
      setText(day)
      setOpen(false)
      onCancel()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      confirming.current = true
      event.currentTarget.blur()
      confirming.current = false
    }
  }

  // Focus can move between the two inputs and the portaled calendar. They
  // form one field, including when a month control takes keyboard focus.
  return <div className="flex w-full min-w-0 flex-wrap items-center gap-1"
    onInput={() => { settled.current = false }} onBlur={event => leave(event.relatedTarget)}>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <Input ref={input} type="text" aria-label={label} placeholder="YYYY-MM-DD" disabled={disabled}
          aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? calendarId : undefined}
          value={text} aria-invalid={!!text && !selected} onFocus={showCalendar} onClick={showCalendar}
          onChange={event => {
            settled.current = false
            onInput(formatInput(event.target.value))
            setText(event.target.value)
            const date = dayOf(event.target.value)
            if (date) setMonth(date)
          }}
          onKeyDown={keyDown} />
      </PopoverAnchor>
      <PopoverContent ref={calendar} id={calendarId} aria-label={label} align="start" collisionPadding={8}
        className="max-h-(--radix-popover-content-available-height) w-fit overflow-y-auto p-0"
        onOpenAutoFocus={event => event.preventDefault()}
        onCloseAutoFocus={event => event.preventDefault()}
        onInteractOutside={event => {
          if (event.target === input.current) event.preventDefault()
          else if (calendar.current?.contains(document.activeElement)) leave(event.target)
        }}
        onEscapeKeyDown={() => { if (calendar.current?.contains(document.activeElement)) closeCalendar() }}>
        <Calendar mode="single" required selected={selected} month={month} onMonthChange={setMonth}
          captionLayout="dropdown" className="[--cell-size:--spacing(8)]"
          startMonth={new Date(Math.min(1900, selected?.getFullYear() ?? 1900), 0)}
          endMonth={new Date(Math.max(2100, selected?.getFullYear() ?? 2100), 11)}
          onSelect={date => {
            const picked = format(date, 'yyyy-MM-dd')
            onInput(formatInput(picked))
            setText(picked)
            save(picked, true)
            closeCalendar()
          }} />
      </PopoverContent>
    </Popover>
    {withTime && <Input ref={clock} type="time" className="appearance-none [&::-webkit-calendar-picker-indicator]:hidden" aria-label={label + ' time'} disabled={disabled}
      defaultValue={draftTime ?? time} step={time.length > 5 ? 1 : 60} onKeyDown={keyDown}
      onInput={event => onInput(formatInput(text, event.currentTarget.value))} />}
  </div>
}
