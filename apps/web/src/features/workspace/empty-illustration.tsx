import { IsometricIllustration } from '@/components/isometric-illustration'
import { EmptyMedia } from '@/components/ui/empty'

export function EmptyIllustration({ kind }: { kind: 'workspace' | 'trash' }) {
  return (
    <EmptyMedia aria-hidden="true" className="text-muted-foreground/80">
      <IsometricIllustration kind={kind} />
    </EmptyMedia>
  )
}
