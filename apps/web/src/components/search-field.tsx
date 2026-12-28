import type { ComponentProps, ReactNode } from 'react'
import { Search } from '@/components/icons'
import { InputGroup, InputGroupAddon } from '@/components/ui/input-group'
import { cn } from '@/lib/utils'

export function SearchField({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <InputGroup className={cn(
      'h-8! rounded-lg! border-input/30 bg-input/30 shadow-none! has-[:focus-visible]:border-ring has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/22 *:data-[slot=input-group-addon]:pl-2!',
      className,
    )}>
      {children}
      <InputGroupAddon>
        <Search className="size-4 shrink-0 opacity-50" />
      </InputGroupAddon>
    </InputGroup>
  )
}

export function SearchInput({ className, ...props }: ComponentProps<'input'>) {
  return (
    <SearchField className={className}>
      <input className="w-full min-w-0 bg-transparent text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50" {...props} />
    </SearchField>
  )
}
