import { useMemo } from "react";

import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { CommentAvatar } from "@/features/workspace/comments/avatar";
import {
  timeAgo,
  userLabel,
} from "@/features/workspace/comments/utils";
import {
  commentThreadLabel,
  commentThreadMatchesAnchor,
} from "@/features/workspace/details/details-sidebar-activity";
import {
  DetailsGroupLabel,
} from "@/features/workspace/details/details-sidebar-shared";
import type {
  CommentThread,
  ResolvedCommentAnchor,
} from "@/lib/workspace/types";

export function CommentsTab({
  comments,
  resolvedAnchors,
  resolvedComments,
  onSelectCommentThread,
}: {
  comments: Array<CommentThread>;
  resolvedAnchors: Array<ResolvedCommentAnchor>;
  resolvedComments: Array<CommentThread>;
  onSelectCommentThread: (threadId: string) => void;
}) {
  const orderedOpen = useMemo(
    () => orderCommentThreads(comments, resolvedAnchors),
    [comments, resolvedAnchors],
  );
  const orderedResolved = useMemo(
    () => orderCommentThreads(resolvedComments, resolvedAnchors),
    [resolvedComments, resolvedAnchors],
  );

  return (
    <>
      <CommentGroup
        count={orderedOpen.length}
        label="Open"
        threads={orderedOpen}
        onSelectCommentThread={onSelectCommentThread}
      />
      <CommentGroup
        count={orderedResolved.length}
        label="Resolved"
        resolved
        threads={orderedResolved}
        onSelectCommentThread={onSelectCommentThread}
      />
    </>
  );
}

function CommentGroup({
  count,
  label,
  resolved = false,
  threads,
  onSelectCommentThread,
}: {
  count: number;
  label: string;
  resolved?: boolean;
  threads: Array<CommentThread>;
  onSelectCommentThread: (threadId: string) => void;
}) {
  return (
    <SidebarGroup>
      <DetailsGroupLabel count={count}>{label}</DetailsGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {threads.length > 0 ? (
            threads.map((thread) => (
              <SidebarMenuItem key={thread.clientId ?? thread.id}>
                <SidebarMenuButton
                  size="multiline"
                  onClick={() => onSelectCommentThread(thread.id)}
                  type="button"
                >
                  <CommentAvatar className="mt-0.5 size-5!" user={thread.messages[0]?.user ?? thread.createdBy} />
                  <span className="min-w-0">
                    <span className="block truncate">{commentThreadLabel(thread)}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {resolved ? resolvedCommentThreadMeta(thread) : commentThreadMeta(thread)}
                    </span>
                  </span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))
          ) : null}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

export function orderCommentThreads(
  threads: Array<CommentThread>,
  resolvedAnchors: Array<ResolvedCommentAnchor>,
) {
  return [...threads].sort((first, second) => {
    const firstPosition = commentThreadAnchorPosition(first, resolvedAnchors);
    const secondPosition = commentThreadAnchorPosition(second, resolvedAnchors);

    return (
      firstPosition - secondPosition ||
      Date.parse(first.createdAt) - Date.parse(second.createdAt)
    );
  });
}

function commentThreadAnchorPosition(
  thread: CommentThread,
  resolvedAnchors: Array<ResolvedCommentAnchor>,
) {
  return resolvedAnchors.find((anchor) => commentThreadMatchesAnchor(thread, anchor))?.from ?? Number.MAX_SAFE_INTEGER;
}

function commentThreadMeta(thread: CommentThread) {
  const message = thread.messages[0];
  const user = message?.user ?? thread.createdBy;
  const createdAt = message?.createdAt ?? thread.createdAt;

  return `${userLabel(user, "User")} · ${timeAgo(createdAt)}`;
}

function resolvedCommentThreadMeta(thread: CommentThread) {
  if (!thread.resolvedAt) {
    return "Resolved";
  }

  const resolver = thread.resolvedBy
    ? ` by ${userLabel(thread.resolvedBy, "User")}`
    : "";

  return `Resolved${resolver} · ${timeAgo(thread.resolvedAt)}`;
}
