import { Plus } from '@/components/icons'

import { Button } from '@/components/ui/button'
import { SearchInput } from '@/components/search-field'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { SettingsRow } from '@/features/settings/settings-row'
import { MemberRow, MembersTable } from './members-table'
import { WorkspaceDangerRows } from './workspace-danger-zone'

export function WorkspaceDetailLoading() {
  return (
    <>
      <section className="scroll-mt-6 space-y-4" id="profile">
        <h2 className="text-base font-semibold">Profile</h2>
        <div className="divide-y gap-0 rounded-lg border bg-card">
          <SettingsRow
            label={
              <>
                <Label>Picture</Label>
                <p className="text-sm text-muted-foreground">Shown in the workspace switcher and settings.</p>
              </>
            }
          >
            <Skeleton className="size-9 rounded-md" />
          </SettingsRow>

          <LoadingInputRow description="Workspace display name." label="Name" />
          <LoadingInputRow description="Unique workspace identifier." label="Handle" />
        </div>
      </section>

      <section className="@container scroll-mt-6 space-y-4" id="members">
        <h2 className="text-base font-semibold">Members</h2>
        <div className="flex flex-wrap items-center gap-3">
          <SearchInput className="w-full @lg:w-56" disabled placeholder="Search members..." />
          <Select disabled value="all">
            <SelectTrigger>
              <SelectValue placeholder="All" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">All</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          <Button className="ml-auto" disabled type="button">
            <Plus data-icon="inline-start" />
            Invite member
          </Button>
        </div>

        <MembersTable>
          <MemberRow
            avatar={<Skeleton className="size-8 shrink-0 rounded-full" />}
            identity={
              <>
                <Skeleton className="h-4 w-28 max-w-full" />
                <Skeleton className="h-4 w-44 max-w-full" />
              </>
            }
            handle={<Skeleton className="h-4 w-24 max-w-full" />}
            status={<Skeleton className="h-5 w-16 rounded-full" />}
            role={<Skeleton className="h-7 w-full" />}
            actions={<Skeleton className="ml-auto size-7" />}
          />
        </MembersTable>
      </section>

      <section className="space-y-4">
        <h2 className="text-base font-semibold">API &amp; MCP</h2>
        <Skeleton className="h-32 w-full rounded-lg" />
        <div className="rounded-lg border bg-card">
          <LoadingInputRow label="External access" description="Set the maximum access for MCP apps and personal API keys in this workspace." />
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-base font-semibold">File sync</h2>
        <Skeleton className="h-24 w-full rounded-lg" />
      </section>

      <section className="scroll-mt-6 space-y-4" id="sidebar">
        <h2 className="text-base font-semibold">Sidebar</h2>
        <div className="divide-y gap-0 rounded-lg border bg-card">
          <SettingsRow
            controlClassName="md:flex md:justify-end"
            label={
              <>
                <Label>Show favorites section</Label>
                <p className="text-sm text-muted-foreground">Show favorited notes, folders, and files in this workspace sidebar.</p>
              </>
            }
          >
            <Skeleton className="h-6 w-10 rounded-full" />
          </SettingsRow>
        </div>
      </section>

      <WorkspaceDangerRows leaveReason={null} deleteReason={null} />
    </>
  )
}

function LoadingInputRow({ description, label }: { description: string; label: string }) {
  return (
    <SettingsRow
      label={
        <>
          <Label>{label}</Label>
          <p className="text-sm text-muted-foreground">{description}</p>
        </>
      }
    >
      <Skeleton className="h-8 w-full" />
    </SettingsRow>
  )
}
