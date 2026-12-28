import { Copy } from '@/components/icons'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxValue,
  useComboboxAnchor,
} from '@/components/ui/combobox'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'
import type { WorkspaceSummary } from '@/lib/workspace/types'

type Workspace = Pick<WorkspaceSummary, 'id' | 'name' | 'handle'>

export function WorkspaceAccess({
  workspaces,
  all,
  setAll,
  selected,
  setSelected,
  saving,
}: {
  workspaces: Workspace[]
  all: boolean
  setAll: (all: boolean) => void
  selected: string[]
  setSelected: (selected: string[]) => void
  saving: boolean
}) {
  const anchor = useComboboxAnchor()
  const items = new Map(workspaces.map((ws) => [ws.id, ws]))
  const choices = selected.map((id) => items.get(id) ?? { id, name: 'Unavailable workspace', handle: '' })
  return (
    <Field className="gap-2">
      <Field orientation="horizontal">
        <Switch
          id="restrict-workspaces"
          checked={!all}
          disabled={saving}
          aria-describedby="workspace-scope"
          onCheckedChange={(checked) => setAll(!checked)}
        />
        <FieldLabel htmlFor="restrict-workspaces">Restrict workspaces</FieldLabel>
      </Field>
      <FieldDescription id="workspace-scope">
        Turn off to allow access to all current and future workspaces.
      </FieldDescription>
      <Combobox
        multiple
        items={workspaces}
        value={all ? [] : choices}
        disabled={saving || all || (!workspaces.length && !choices.length)}
        itemToStringLabel={(ws) => ws.name}
        isItemEqualToValue={(a, b) => a.id === b.id}
        onValueChange={(next) => setSelected(next.map((ws) => ws.id))}
      >
        <ComboboxChips
          ref={anchor}
          className="max-h-28 overflow-y-auto scrollbar scrollbar-thin has-disabled:opacity-60"
        >
          <ComboboxValue>
            {!all &&
              choices.map((ws) => (
                <ComboboxChip key={ws.id} className="max-w-full">
                  <span className="truncate">{ws.name}</span>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    title="Copy workspace ID"
                    aria-label={'Copy workspace ID for ' + ws.name}
                    onClick={async (event) => {
                      event.stopPropagation()
                      try {
                        await navigator.clipboard.writeText(ws.id)
                        toast.success('Workspace ID copied')
                      } catch {
                        toast.error('Could not copy workspace ID')
                      }
                    }}
                  >
                    <Copy />
                  </Button>
                </ComboboxChip>
              ))}
          </ComboboxValue>
          <ComboboxChipsInput
            aria-label="Workspaces"
            placeholder={all ? 'All workspaces' : choices.length ? undefined : 'Select workspaces…'}
          />
        </ComboboxChips>
        <ComboboxContent anchor={anchor} className="pointer-events-auto">
          <ComboboxEmpty>No matching workspaces</ComboboxEmpty>
          <ComboboxList>
            {(ws: Workspace) => (
              <ComboboxItem key={ws.id} value={ws}>
                <span className="truncate">{ws.name}</span>
                <span className="truncate text-muted-foreground">{ws.handle}</span>
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </Field>
  )
}
