import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'

const instructions = {
  Claude: 'Add a custom connector in Claude and enter the server URL.',
  ChatGPT: 'Create a custom MCP app in ChatGPT using the server URL and OAuth.',
  Cursor: 'Add a remote MCP server to Cursor using this URL.',
  Other: 'Add a Streamable HTTP server in an MCP client that supports OAuth.',
}

export function ConnectApps() {
  const [provider, setProvider] = useState('Claude')
  const url = new URL('/api/mcp', window.location.origin).href
  return (
    <div className="space-y-3">
      <NativeSelect aria-label="AI tool" value={provider} onChange={(e) => setProvider(e.target.value)}>
        {Object.keys(instructions).map((name) => (
          <NativeSelectOption key={name}>{name}</NativeSelectOption>
        ))}
      </NativeSelect>
      <p className="text-sm text-muted-foreground">
        {Object.entries(instructions).find(([name]) => name === provider)?.[1]} Sign in to Classy and choose
        permissions and workspaces when prompted.
      </p>
      <div className="flex gap-2">
        <Input readOnly aria-label="MCP server URL" value={url} />
        <Button
          variant="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url)
              toast.success('Server URL copied')
            } catch {
              toast.error('Select and copy the server URL manually.')
            }
          }}
        >
          Copy URL
        </Button>
      </div>
    </div>
  )
}
