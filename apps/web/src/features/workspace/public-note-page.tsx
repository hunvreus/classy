import { Link } from '@tanstack/react-router'

import { Button } from '@/components/ui/button'
import type { PublicNotePageData } from '@classy/contracts/navigation'

type PublicNotePageProps = {
  note: PublicNotePageData
  redirect: string
}

export function PublicNotePage({ note, redirect }: PublicNotePageProps) {
  return (
    <main className="min-h-dvh bg-background text-foreground">
      <PublicShareBanner accessLevel={note.accessLevel} redirect={redirect} />
      <article className="mx-auto w-full max-w-175 px-6 py-16 font-mono text-base leading-7 text-editor-content wrap-anywhere">
        {!note.html.trimStart().startsWith('<h1>') && (
          <h1 className="mb-8 text-4xl font-semibold leading-tight text-editor-heading">{note.title}</h1>
        )}
        <div
          className="public-note-content"
          dangerouslySetInnerHTML={{ __html: note.html }}
        />
      </article>
    </main>
  )
}

function PublicShareBanner({
  accessLevel,
  redirect,
}: {
  accessLevel: PublicNotePageData['accessLevel']
  redirect: string
}) {
  const content = bannerContent(accessLevel)

  return (
    <div className="sticky top-0 z-20 flex min-h-12 items-center justify-center gap-3 border-b bg-muted/95 px-4 py-2 text-sm text-muted-foreground backdrop-blur">
      <p className="min-w-0 text-center font-medium">{content.message}</p>
      <Button asChild size="sm" type="button" variant="outline">
        <Link to="/login" search={{ redirect }}>
          {content.action}
        </Link>
      </Button>
    </div>
  )
}

function bannerContent(accessLevel: PublicNotePageData['accessLevel']) {
  if (accessLevel === 'comment') {
    return {
      action: 'Sign up or log in to comment',
      message: 'Anyone with a Classy account can comment on this page.',
    }
  }

  if (accessLevel === 'edit') {
    return {
      action: 'Sign up or log in to edit',
      message: 'Anyone with a Classy account can edit this page.',
    }
  }

  return {
    action: 'Sign up or log in',
    message: 'Sign up to start writing with Classy.',
  }
}
