import { connectionGuides } from '@classy/contracts/docs'
import { Link } from '@tanstack/react-router'
import { BookOpen, Connect, Copy } from '@/components/icons'
import { toast } from 'sonner'
import { WorkspaceBanner } from './workspace-banner'
import { Button } from '@/components/ui/button'

function Endpoint({ label, path }: { label: string; path: string }) {
  const url = new URL(path, window.location.origin).href
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      toast.success(label + ' URL copied')
    } catch {
      toast.error('Select and copy the URL manually.')
    }
  }
  return (
    <span className="text-foreground">
      <span className="select-all [overflow-wrap:anywhere]">{url}</span>
      <Button
        size="icon-xs"
        variant="ghost"
        className="align-middle text-muted-foreground"
        aria-label={'Copy ' + label + ' URL'}
        onClick={copy}
      >
        <Copy />
      </Button>
    </span>
  )
}

export function ConnectTools() {
  return (
    <WorkspaceBanner
      title="Connect your tools"
      illustration="tools"
      actions={
        <>
          <Button size="sm" asChild>
            <Link to="/settings/connections">
              <Connect data-icon="inline-start" />
              Manage connections
            </Link>
          </Button>
          {(['api', 'mcp'] as const).map((name) => (
            <Button key={name} size="sm" variant="outline" asChild>
              <a href={connectionGuides[name]} target="_blank" rel="noopener noreferrer">
                <BookOpen data-icon="inline-start" />
                {name.toUpperCase()} docs
              </a>
            </Button>
          ))}
        </>
      }
    >
      Use a personal API key for requests to <Endpoint label="API" path="/api/agent" /> or add{' '}
      <Endpoint label="MCP" path="/api/mcp" /> to your MCP client and sign in. Your workspace permissions
      apply to both.
    </WorkspaceBanner>
  )
}
