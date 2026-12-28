import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Eye,
  TriangleAlert as AlertTriangle,
  Copy,
  FileAdd,
  FolderInput,
  Lock,
  MessageSquareCheck,
  MessageSquarePlus,
  MessageSquareText,
  InputCursorText,
  ReferenceLink,
  RotateCcw,
  Share,
  Pen,
  Trash2,
  LockOpen as Unlock,
} from "@/components/icons";

import { ReadFeedback, type ReadState } from "@/components/read-feedback";
import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarImage,
} from "@/components/ui/avatar";
import { SidebarShowMore } from "../sidebar/show-more";
import { Skeleton } from "@/components/ui/skeleton";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { timeAgo, userLabel } from "@/features/workspace/comments/utils";
import type {
  FileAsset,
  CommentThread,
  Note,
  ResolvedCommentAnchor,
  WorkspaceUser,
} from "@/lib/workspace/types";
import { NoteHistoryDialog } from "@/features/workspace/notes/history";
import { queryKeys } from "@/lib/query";
import { loadFileRefs, loadNoteEvents, loadNoteHistory } from "@/lib/workspace/note-api";
import { getUserFallback } from "@/lib/workspace/display";
import { cn } from "@/lib/utils";
import {
  activityItemsFromComments,
  activityItemsFromEvents,
  activityItemsFromVersions,
  formatActivityUsers,
  groupActivityItems,
  type ActivityIcon,
  type ActivityItem,
} from "@/features/workspace/details/details-sidebar-activity";
import { CommentsTab } from "@/features/workspace/details/details-sidebar-comments";
import { Backlinks } from "@/features/workspace/details/details-sidebar-refs";
import {
  DetailsGroupLabel,
} from "@/features/workspace/details/details-sidebar-shared";
export { ReferencesTab } from "./details-sidebar-refs";

const INITIAL_VIEWERS = 3;
const ACTIVITY_INITIAL_LIMIT = 100;
const ACTIVITY_LIMIT_STEP = 100;

export function NoteCommentsTab({
  comments, resolvedComments, resolvedAnchors, onSelectCommentThread, read,
}: {
  comments: CommentThread[];
  resolvedComments: CommentThread[];
  resolvedAnchors: ResolvedCommentAnchor[];
  onSelectCommentThread: (threadId: string) => void;
  read: ReadState | null;
}) {
  const hasComments = comments.length > 0 || resolvedComments.length > 0;
  return (
    <>
      {read && <ReadFeedback query={read} emptyTitle={hasComments ? undefined : "No comments yet"} />}
      {!read && !hasComments && <ReadFeedback emptyTitle="No comments yet" />}
      {hasComments && (
        <CommentsTab
          comments={comments}
          resolvedAnchors={resolvedAnchors}
          resolvedComments={resolvedComments}
          onSelectCommentThread={onSelectCommentThread}
        />
      )}
    </>
  );
}

export function FileBacklinks({ file }: { file: FileAsset }) {
  const refs = useQuery({
    queryKey: queryKeys.fileRefs(file.workspaceId, file.id),
    queryFn: () => loadFileRefs(file.workspaceId, file.id),
  });
  const backlinks = refs.data?.backlinks ?? [];
  return (
    <>
      {!refs.isPending && <ReadFeedback query={refs} emptyTitle={backlinks.length ? undefined : "No backlinks yet"} />}
      {(refs.isPending || backlinks.length > 0) && <Backlinks backlinks={backlinks} isLoading={refs.isPending} />}
    </>
  );
}

export function ActivityTab({
  userId,
  commentsRead,
  comments,
  note,
  resolvedAnchors,
  onSelectCommentThread,
  onShare,
}: {
  userId: string;
  commentsRead: ReadState | null;
  comments: Array<CommentThread>;
  note: Note;
  resolvedAnchors: Array<ResolvedCommentAnchor>;
  onSelectCommentThread: (threadId: string) => void;
  onShare: () => void;
}) {
  const [historyDialogOpen, setHistoryDialogOpen] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(ACTIVITY_INITIAL_LIMIT);
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const historyQuery = useQuery({
    queryFn: async () =>
      (await loadNoteHistory(note.workspaceId, note.id)).history,
    queryKey: queryKeys.noteHistory(note.workspaceId, note.id),
  });
  const eventsQuery = useQuery({
    queryFn: () => loadNoteEvents(note.workspaceId, note.id),
    gcTime: 0,
    queryKey: queryKeys.noteEvents(note.workspaceId, note.id),
  });
  const [allViewers, setAllViewers] = useState(false);
  const items = useMemo(() => [
    ...activityItemsFromVersions(historyQuery.data ?? [], userId),
    ...activityItemsFromComments(comments, resolvedAnchors, userId),
    ...activityItemsFromEvents(eventsQuery.data?.events ?? [], userId),
  ], [comments, eventsQuery.data, historyQuery.data, resolvedAnchors, userId]);
  const groups = useMemo(() => groupActivityItems(items, visibleLimit), [items, visibleLimit]);
  const viewers = eventsQuery.isError ? [] : eventsQuery.data?.viewers ?? [];
  const hasMore = items.length > visibleLimit;
  const reads = [historyQuery, eventsQuery, commentsRead];
  const failure = reads.find(read => read?.error);
  const initialLoading = !groups.length && !failure && reads.some(read => read?.isPending);

  return (
    <>
      {initialLoading ? (
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              <ActivitySkeletonItems />
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ) : (
        <>
          <ReadFeedback
            query={failure ?? historyQuery}
            emptyTitle={!groups.length && !viewers.length ? "No activity yet" : undefined}
          />
          {viewers.length > 0 && (
            <SidebarGroup>
              <DetailsGroupLabel>Recent viewers</DetailsGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {viewers.slice(0, allViewers ? undefined : INITIAL_VIEWERS).map(viewer => (
                    <SidebarMenuItem key={viewer.id}>
                      <ActivityRow
                        icon="view"
                        label={`Viewed by ${viewer.name || "Workspace member"}`}
                        actors={[{ ...viewer, handle: null, email: null }]}
                        createdAt={viewer.viewedAt}
                      />
                    </SidebarMenuItem>
                  ))}
                  {viewers.length > INITIAL_VIEWERS && (
                    <SidebarShowMore expanded={allViewers} onClick={() => setAllViewers(value => !value)} />
                  )}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          )}
          {groups.map((group, index) => (
            <SidebarGroup key={group.heading}>
              <DetailsGroupLabel>{group.heading}</DetailsGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {group.items.map((item) => (
                    <SidebarMenuItem key={item.id}>
                      <ActivityRow
                        {...item}
                        onClick={item.action ? () => {
                          const action = item.action;
                          if (action?.type === "comment") onSelectCommentThread(action.threadId);
                          if (action?.type === "share") onShare();
                          if (action?.type === "version") {
                            setSelectedVersionId(action.versionId);
                            setHistoryDialogOpen(true);
                          }
                        } : undefined}
                      />
                    </SidebarMenuItem>
                  ))}
                  {hasMore && index === groups.length - 1 && (
                    <SidebarShowMore onClick={() => setVisibleLimit(current => current + ACTIVITY_LIMIT_STEP)} />
                  )}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
        </>
      )}
      <NoteHistoryDialog
        note={note}
        open={historyDialogOpen}
        selectedVersionId={selectedVersionId}
        workspaceId={note.workspaceId}
        onOpenChange={setHistoryDialogOpen}
      />
    </>
  );
}

function ActivityRow({ icon, label, actors, createdAt, onClick }:
  Pick<ActivityItem, "icon" | "label" | "actors" | "createdAt"> & { onClick?: () => void }) {
  const style = "flex min-h-12 w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-subtle-foreground";
  const content = (
    <>
      <ActivityIconGlyph icon={icon} />
      <span className="min-w-0 flex-1">
        <span className="block wrap-anywhere">{label}</span>
        <time className="block text-xs text-muted-foreground" dateTime={createdAt}
          title={new Date(createdAt).toLocaleString()}>{timeAgo(createdAt)}</time>
      </span>
      <ActivityActors actors={actors} />
    </>
  );

  if (!onClick) return <div className={style}>{content}</div>;
  return (
    <button
      className={cn(style, "outline-hidden hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring")}
      onClick={onClick}
      type="button"
    >
      {content}
    </button>
  );
}

function ActivityIconGlyph({ icon }: { icon: ActivityIcon }) {
  const Icon = activityIcon(icon);
  return (
    <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center text-muted-foreground">
      <Icon className="size-4" />
    </span>
  );
}

function ActivityActors({ actors }: { actors: Array<WorkspaceUser> }) {
  if (actors.length === 0) {
    return null;
  }

  const visibleActors = actors.slice(0, 3);
  const hiddenCount = Math.max(0, actors.length - visibleActors.length);
  const label = formatActivityUsers(actors);

  return (
    <AvatarGroup aria-label={label} className="ml-auto mt-0.5 shrink-0">
      {visibleActors.map((actor, index) => (
        <Avatar
          aria-label={userLabel(actor, "User")}
          key={actor.id || `${actor.email ?? actor.name}-${index}`}
          seed={actor.id || actor.email}
          size="sm"
        >
          {actor.image ? (
            <AvatarImage alt={userLabel(actor, "User")} src={actor.image} />
          ) : null}
          <AvatarFallback>{getUserFallback(actor)}</AvatarFallback>
        </Avatar>
      ))}
      {hiddenCount > 0 ? (
        <AvatarGroupCount className="text-[11px]">
          +{hiddenCount}
        </AvatarGroupCount>
      ) : null}
    </AvatarGroup>
  );
}

function activityIcon(icon: ActivityIcon) {
  switch (icon) {
    case "comment":
      return MessageSquareText;
    case "commentAdded":
      return MessageSquarePlus;
    case "commentResolved":
      return MessageSquareCheck;
    case "copy":
      return Copy;
    case "created":
      return FileAdd;
    case "locked":
      return Lock;
    case "moved":
      return FolderInput;
    case "ref":
      return ReferenceLink;
    case "refConflict":
      return AlertTriangle;
    case "renamed":
      return InputCursorText;
    case "restored":
      return RotateCcw;
    case "share":
      return Share;
    case "trashed":
      return Trash2;
    case "unlocked":
      return Unlock;
    case "view":
      return Eye;
    case "version":
      return Pen;
  }
}

function ActivitySkeletonItems() {
  return (
    <>
      <DetailsGroupLabel>
        <Skeleton className="h-3 w-20" />
      </DetailsGroupLabel>
      <ActivitySkeletonItem />
      <ActivitySkeletonItem />
      <ActivitySkeletonItem />
      <ActivitySkeletonItem />
    </>
  );
}

function ActivitySkeletonItem() {
  return (
    <SidebarMenuItem>
      <div className="flex min-h-8 items-start gap-2 px-2 py-1.5">
        <Skeleton className="mt-0.5 size-5 shrink-0" />
        <span className="min-w-0 flex-1 space-y-1">
          <Skeleton className="h-3 w-4/5" />
          <Skeleton className="h-2.5 w-1/3" />
        </span>
      </div>
    </SidebarMenuItem>
  );
}
