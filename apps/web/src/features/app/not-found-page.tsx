import { Link } from '@tanstack/react-router'

import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'

type NotFoundPageProps = {
  description?: string
  title?: string
}

export function NotFoundPage() {
  return <NotFoundContent />
}

export function NotFoundContent({
  description = 'The page you requested does not exist.',
  title = 'Page not found',
}: NotFoundPageProps) {
  return (
    <main className="flex min-h-screen items-center justify-center px-6 py-12">
      <Empty className="max-w-md px-0 [overflow-wrap:anywhere]">
        <EmptyHeader>
          <EmptyTitle aria-level={1} role="heading">{title}</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex-row justify-center gap-2">
          <Button size="sm" asChild type="button">
            <Link to="/">Go home</Link>
          </Button>
        </EmptyContent>
      </Empty>
    </main>
  )
}
