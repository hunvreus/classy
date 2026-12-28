import type { ReactNode } from 'react'
import { IsometricIllustration } from '@/components/isometric-illustration'

type WorkspaceBannerProps = {
  title: string
  illustration: 'workspace' | 'tools'
  children: ReactNode
  actions?: ReactNode
}

export function WorkspaceBanner({ title, illustration, children, actions }: WorkspaceBannerProps) {
  return (
    <section aria-label={title} className="@container rounded-lg border bg-card p-4 text-sm">
      <div className="flex items-center gap-6">
        <div className="min-w-0 flex-1">
          {illustration === 'workspace' && <h2 className="mb-1 font-medium">{title}</h2>}
          <p className="text-pretty text-muted-foreground">{children}</p>
          {actions && <div className="mt-3 flex flex-wrap gap-2">{actions}</div>}
        </div>
        <div className="relative hidden w-26 shrink-0 self-stretch text-muted-foreground/70 @min-[32rem]:block [&>svg]:absolute [&>svg]:inset-0 [&>svg]:m-auto [&>svg]:h-full [&>svg]:max-h-14 [&>svg]:w-full">
          <IsometricIllustration kind={illustration} />
        </div>
      </div>
    </section>
  )
}
