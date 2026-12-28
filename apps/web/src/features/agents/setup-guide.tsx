import { connectionGuides } from '@classy/contracts/docs'
import { BookOpen } from '@/components/icons'
import { Button } from '@/components/ui/button'

const labels = { api: 'API', mcp: 'MCP', sync: 'File sync' }

export function SetupGuide({ topic }: { topic: keyof typeof connectionGuides }) {
  return (
    <Button asChild variant="ghost" size="sm" className="text-muted-foreground">
      <a href={connectionGuides[topic]} target="_blank" rel="noopener noreferrer" aria-label={labels[topic] + ' setup guide'}>
        <BookOpen data-icon="inline-start" />
        <span className="hidden @lg:inline">Setup guide</span>
      </a>
    </Button>
  )
}
