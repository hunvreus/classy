import type { ReactNode } from 'react'

export function DocumentHeaderRow({ leading, children, details }: {
  leading: ReactNode
  children: ReactNode
  details?: ReactNode
}) {
  return (
    <div className="@container flex h-11 items-center justify-between px-3">
      <div className="flex min-w-0 items-center gap-1">{leading}</div>
      <div className="flex shrink-0 items-center gap-1 @max-sm:gap-0">
        {children}
        {details && (
          <>
            <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-border" role="separator" />
            {details}
          </>
        )}
      </div>
    </div>
  )
}
