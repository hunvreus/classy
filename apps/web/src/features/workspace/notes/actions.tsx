import {
  Copy,
  ArrowUpToLine,
  Share,
  Lock,
  LockOpen,
  Star,
  StarOff,
  Trash2,
} from '@/components/icons'

import {
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu'
import type { NoteMetadata, ResourcePermissions } from '@/lib/workspace/types'

export type NoteActionHandlers = {
  onDelete: (note: NoteMetadata) => void
  onDuplicate: (note: NoteMetadata) => void
  onLock: (note: NoteMetadata) => void
  onMove: (note: NoteMetadata) => void
  onShare: (note: NoteMetadata) => void
  onToggleFavorite: (note: NoteMetadata) => void
  onCopyUrl: (note: NoteMetadata) => void
  onCopyMarkdown: (note: NoteMetadata) => void
  onDownload?: (note: NoteMetadata) => void
}

type NoteActionsProps = NoteActionHandlers & {
  includeShare?: boolean
  permissions: ResourcePermissions
  note: NoteMetadata
}

export function NoteActions(props: NoteActionsProps) {
  return (
    <DropdownMenuContent align="end" className="min-w-36">
      <NoteActionItems {...props} />
    </DropdownMenuContent>
  )
}

export function NoteActionItems({
  includeShare = true,
  permissions,
  note,
  onDelete,
  onDuplicate,
  onLock,
  onMove,
  onShare,
  onToggleFavorite,
  onCopyUrl,
  onCopyMarkdown,
  onDownload,
}: NoteActionsProps) {
  return (
    <>
      {includeShare ? (
        <>
          <DropdownMenuItem disabled={!permissions.canShare} onSelect={() => onShare(note)}>
            <Share />
            Share...
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      ) : null}
      <DropdownMenuGroup>
        <DropdownMenuItem disabled={!permissions.canFavorite} onSelect={() => onToggleFavorite(note)}>
          {note.favorite ? <StarOff /> : <Star />}
          {note.favorite ? 'Unfavorite' : 'Favorite'}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!permissions.canLock} onSelect={() => onLock(note)}>
          {note.locked ? <LockOpen /> : <Lock />}
          {note.locked ? 'Unlock' : 'Lock'}
        </DropdownMenuItem>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuItem disabled={!permissions.canDuplicate} inset onSelect={() => onDuplicate(note)}>
          Duplicate
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!permissions.canMove} inset onSelect={() => onMove(note)}>
          Move...
        </DropdownMenuItem>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Copy />
            Copy
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="min-w-36">
            <DropdownMenuGroup>
              <DropdownMenuItem onSelect={() => onCopyMarkdown(note)}>Markdown</DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem inset onSelect={() => onCopyUrl(note)}>
          Copy link
        </DropdownMenuItem>
        {onDownload && (
          <DropdownMenuItem onSelect={() => onDownload(note)}>
            <ArrowUpToLine />
            Export...
          </DropdownMenuItem>
        )}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={!permissions.canDelete} onSelect={() => onDelete(note)} variant="destructive">
        <Trash2 />
        Delete
      </DropdownMenuItem>
    </>
  )
}
