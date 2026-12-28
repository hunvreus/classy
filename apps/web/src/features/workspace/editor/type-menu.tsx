import { Button } from '@/components/ui/button'
import { Check, ChevronDown, type IconComponent } from '@/components/icons'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'

type Choice = { label: string; icon: IconComponent }

export function TypeMenu<T extends string>({ label, options, value, onChange, available, disabled, showLabel, customTitle }: {
  label: string
  options: Record<T, Choice>
  value: T
  onChange: (next: T) => void
  available?: (type: T) => boolean
  disabled?: boolean
  showLabel?: boolean
  customTitle?: boolean
}) {
  const current = options[value]
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        {showLabel ? <button type="button" aria-label={label + ', ' + current.label} title={current.label} className="cm-callout-trigger">
          <current.icon className="size-4 shrink-0" />
          {!customTitle && <span className="cm-callout-title">{current.label}</span>}
          {!customTitle && !disabled && <ChevronDown className="size-3.5" />}
        </button> : <Button type="button" variant="ghost" size="icon-sm" aria-label={label + ', ' + current.label}
          title={current.label} className="cm-property-type text-muted-foreground">
          <current.icon />
        </Button>}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-44" onCloseAutoFocus={event => {
        if (document.activeElement instanceof HTMLInputElement || document.activeElement?.matches('.cm-property-value :is(button, textarea)')) event.preventDefault()
      }}>
        {(Object.keys(options) as T[]).map(type => {
          if (available && !available(type)) return null
          const { icon: Icon, label: name } = options[type]
          return (
            <DropdownMenuItem key={type} onSelect={() => { if (value !== type) onChange(type) }}>
              <Icon />{name}
              {value === type && <Check className="ml-auto" />}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
