import { Skeleton } from '@/components/ui/skeleton'

export function SettingsSkeleton() {
  return (
    <div className="flex min-h-svh" role="status" aria-label="Loading settings">
      <aside className="hidden w-64 shrink-0 flex-col gap-8 border-r bg-sidebar px-4 py-3 md:flex">
        <Skeleton className="h-5 w-28" />
        <div className="space-y-4">
          {['w-24', 'w-32', 'w-28', 'w-32', 'w-24'].map((width, index) => (
            <Skeleton key={index} className={`h-4 ${width}`} />
          ))}
        </div>
        <div className="mt-auto grid size-8 place-items-center">
          <Skeleton className="size-6 rounded-full" />
        </div>
      </aside>
      <div className="mx-auto w-full max-w-3xl space-y-10 px-5 pt-17 sm:px-8">
        <div className="space-y-2">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-5 w-3/4" />
        </div>
        <div className="space-y-4">
          <Skeleton className="h-6 w-24" />
          <div className="divide-y rounded-lg border bg-card">
            {[0, 1, 2].map(row => (
              <div key={row} className="flex items-center justify-between gap-4 p-4">
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-20" />
                  <Skeleton className="h-3 w-3/4" />
                </div>
                <Skeleton className="h-8 w-2/5" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
