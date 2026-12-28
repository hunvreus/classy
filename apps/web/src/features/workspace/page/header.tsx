import type { DocumentHeaderOptions } from "./document-header";
import { useResourceShares } from "../share/use-resource-shares";
import type { useNoteMode } from "./note-mode";
import { isOptimisticNoteId } from "@/lib/workspace/optimistic";
import { displayedNoteName } from "@/lib/workspace/names";
import { markdownFilename } from "@classy/contracts/drive";
import {
  TriangleAlert as AlertTriangle,
  ArrowLeft,
  Bot,
  CloudOff,
  Lock,
  Internet,
  Share,
  Users,
} from "@/components/icons";
import { Link } from "@tanstack/react-router";
import { type CSSProperties, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarIcon,
  AvatarImage,
} from "@/components/ui/avatar";
import {
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  userFallback,
  userLabel,
} from "@/features/workspace/comments/utils";
import { filePath } from "@/lib/files/viewer";
import { fileContentUrl } from "@/lib/workspace/file-api";
import { copyToClipboard } from "@/features/workspace/notes/export";
import { NoteActionItems, type NoteActionHandlers } from "@/features/workspace/notes/actions";
import type {
  FileAsset,
  Note,
} from "@/lib/workspace/types";
import type { PresenceUser } from "@/features/workspace/editor/collab-utils";
import { cn } from "@/lib/utils";

const MAX_PRESENCE_AVATARS = 4;

type DocumentLocation = {
  folderPath?: string;
  notice?: ReactNode;
  workspaceHandle: string;
};

function backToTrash(workspaceHandle: string) {
  return (
    <Button
      asChild
      className="text-muted-foreground hover:text-foreground"
      size="sm"
      variant="ghost"
    >
      <Link params={{ workspaceHandle }} to="/$workspaceHandle/trash">
        <ArrowLeft data-icon="inline-start" />
        <span className="hidden sm:inline">Back to Trash</span>
        <span className="sm:hidden">Trash</span>
      </Link>
    </Button>
  );
}

export function workspaceFileHeader({
  file, folderPath, notice, workspaceHandle,
}: DocumentLocation & { file: FileAsset }): DocumentHeaderOptions {
  const deleted = Boolean(file.deletedAt);
  return {
    filename: deleted ? null : file.name,
    folderPath,
    notice,
    updatedAt: file.updatedAt,
    back: deleted && backToTrash(workspaceHandle),
    actions: {
      label: "File actions",
      disabled: deleted,
      items: (
        <>
          <DropdownMenuItem
            onSelect={() => {
              const path = filePath(workspaceHandle, file.id);
              void copyToClipboard(new URL(path, window.location.origin).href, "Link copied.");
            }}
          >
            Copy link
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a href={fileContentUrl(file.workspaceId, file.id)} download={file.name}>
              Download
            </a>
          </DropdownMenuItem>
        </>
      ),
    },
  };
}

type HeaderProps = DocumentLocation & NoteActionHandlers & {
  collabIssue: "none" | "offline" | "service";
  commentCount: number;
  locked: boolean;
  note: Note;
  mode: ReturnType<typeof useNoteMode>;
  presenceUsers: Array<PresenceUser>;
  statsLabel: string | null;
};

export function workspaceHeader({
  collabIssue, commentCount, locked, note, mode, folderPath, notice,
  presenceUsers, statsLabel, workspaceHandle, ...actions
}: HeaderProps): DocumentHeaderOptions {
  const deleted = Boolean(note.deletedAt);
  return {
    filename: deleted ? null : markdownFilename(displayedNoteName(note), note.id),
    folderPath,
    notice,
    statsLabel,
    updatedAt: note.updatedAt,
    mode: deleted ? undefined : { visual: mode.previews.markdown, onChange: mode.select },
    commentCount,
    tools: (
      <WorkspaceTools
        collabIssue={collabIssue}
        locked={locked}
        note={note}
        onShare={actions.onShare}
        presenceUsers={presenceUsers}
      />
    ),
    back: deleted && backToTrash(workspaceHandle),
    actions: {
      label: "Note actions",
      disabled: deleted || isOptimisticNoteId(note.id),
      items: <NoteActionItems {...actions} includeShare={false} permissions={note.permissions} note={note} />,
    },
  };
}

function WorkspaceTools({
  collabIssue, locked, note, onShare, presenceUsers,
}: Pick<HeaderProps, "collabIssue" | "locked" | "note" | "onShare" | "presenceUsers">) {
  const visiblePresenceUsers = presenceUsers.slice(0, MAX_PRESENCE_AVATARS);
  const hiddenPresenceCount = Math.max(
    0,
    presenceUsers.length - visiblePresenceUsers.length,
  );
  const deleted = Boolean(note.deletedAt);
  const { data: shares } = useResourceShares(
    !deleted && note.permissions.canShare
      ? { workspaceId: note.workspaceId, resourceType: "note", resourceId: note.id }
      : null,
  );
  const ShareIcon = !shares ? Share : shares.publicAccess === "off" ? Users : Internet;
  return (
    <>
      {locked ? (
        <div className="inline-flex items-center gap-1 rounded-md bg-secondary px-2 py-1 text-xs font-medium text-muted-foreground">
          <Lock className="size-3.5" />
          <span className="@max-lg:sr-only">Locked</span>
        </div>
      ) : null}
      {collabIssue !== "none" ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <div
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium",
                collabIssue === "service"
                  ? "bg-destructive/10 text-destructive"
                  : "bg-secondary text-muted-foreground",
              )}
            >
              {collabIssue === "service" ? (
                <AlertTriangle className="size-3.5" />
              ) : (
                <CloudOff className="size-3.5" />
              )}
              <span className="@max-lg:sr-only">{collabIssue === "service" ? "Sync issue" : "Offline"}</span>
            </div>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {collabIssue === "service"
              ? "Sync is currently unavailable."
              : "Edits will be synced next time you are online."}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {presenceUsers.length > 0 ? (
        <AvatarGroup className="@max-2xl:hidden">
          {visiblePresenceUsers.map((user) => (
            <Tooltip key={user.id}>
              <TooltipTrigger asChild>
                <Avatar
                  aria-label={userLabel(user, "User")}
                  className={user.color ? "outline outline-1 outline-offset-0" : undefined}
                  seed={user.id}
                  size="sm"
                  style={presenceAvatarStyle(user.color)}
                >
                  {user.kind === "agent" ? (
                    <AvatarIcon>
                      <Bot />
                    </AvatarIcon>
                  ) : user.image ? (
                    <AvatarImage
                      alt={userLabel(user, "User")}
                      src={user.image}
                    />
                  ) : (
                    <AvatarFallback>{userFallback(user)}</AvatarFallback>
                  )}
                </Avatar>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {userLabel(user, "User")}
              </TooltipContent>
            </Tooltip>
          ))}
          {hiddenPresenceCount > 0 ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <AvatarGroupCount className="text-[11px]">
                  +{hiddenPresenceCount}
                </AvatarGroupCount>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {hiddenPresenceCount} more present
              </TooltipContent>
            </Tooltip>
          ) : null}
        </AvatarGroup>
      ) : null}
      <Button
        className="pr-1.5 text-muted-foreground hover:text-foreground"
        aria-description={shares && (shares.publicAccess === "off" ? "Restricted" : "Anyone with the link")}
        disabled={deleted || !note.permissions.canShare}
        onClick={() => onShare(note)}
        size="sm"
        type="button"
        variant="ghost"
      >
        <ShareIcon data-icon="inline-start" />
        Share
      </Button>
    </>
  );
}

function presenceAvatarStyle(color: string | null): CSSProperties | undefined {
  if (!color) {
    return undefined;
  }

  return {
    outlineColor: color,
  };
}
