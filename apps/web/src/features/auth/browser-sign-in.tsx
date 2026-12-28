import { Button } from '@/components/ui/button'

export function BrowserSignIn({ cancel }: { cancel: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
      <span role="status">Waiting for browser…</span>
      <Button type="button" variant="outline" size="sm" onClick={cancel}>Cancel</Button>
    </div>
  )
}
