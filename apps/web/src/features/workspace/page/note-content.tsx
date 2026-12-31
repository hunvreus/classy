import type { EditorView } from "@codemirror/view";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { LinkFormatOptions } from "@/lib/editor/link-format";
import type { EditorPreferences } from "@/lib/editor/preferences";
import { queryKeys } from "@/lib/query";
import { buildFolderPath } from "@/lib/workspace/display";
import { loadNoteRefs } from "@/lib/workspace/note-api";
import { isOptimisticNoteId } from "@/lib/workspace/optimistic";
import type { CommentDraft, Note, ResolvedCommentAnchor, WorkspaceData, WorkspaceUser } from "@/lib/workspace/types";
import type { PendingCommentConfirmation } from "../comments/confirm-dialog";
import { useNoteComments } from "../comments/use-note-comments";
import { ContentsTab } from "../details/details-sidebar-contents";
import { WorkspaceEditor, type NoteFocusRequest } from "../editor";
import { commentBuffer } from "../editor/comment-drafts";
import type { PresenceUser } from "../editor/collab-utils";
import { MarkdownFileInfo } from "../files/file-info";
import type { NoteActionHandlers } from "../notes/actions";
import { editorStatsLabel, sameResolvedCommentAnchors, workspaceLinkTargets } from "./content-model";
import type { DocumentLayoutProps } from "./document-layout";
import { DocumentView } from "./document-view";
import { workspaceHeader } from "./header";
import type { useNoteMode } from "./note-mode";

const loadDetails = () => import("../details/details-sidebar");
const ActivityTab = lazy(() => loadDetails().then(m => ({ default: m.ActivityTab })));
const ReferencesTab = lazy(() => loadDetails().then(m => ({ default: m.ReferencesTab })));
const NoteCommentsTab = lazy(() => loadDetails().then(m => ({ default: m.NoteCommentsTab })));
const CommentConfirmationDialog = lazy(() =>
  import("@/features/workspace/comments/confirm-dialog").then((module) => ({
    default: module.CommentConfirmationDialog,
  })),
);

export type NoteOptions = {
  focusRequest: NoteFocusRequest | null;
  preferences: EditorPreferences;
  mode: ReturnType<typeof useNoteMode>;
  user: WorkspaceUser;
  actions: NoteActionHandlers;
  onChangeNote: (
    noteId: string,
    content: string,
    meta: { source: "local" | "remote"; persistence: "ws" },
  ) => void;
};

type NoteContentProps = NoteOptions & {
  replies: Map<string, string>;
  data: WorkspaceData;
  note: Note;
  notice?: ReactNode;
  details: DocumentLayoutProps["panel"];
};

// Reopening the same URL must jump again even when the hash hasn't changed.
function useHeadingRequest(path: string) {
  const router = useRouter();
  const [request, setRequest] = useState(() => {
    const { pathname, hash } = router.state.location;
    return pathname === path && hash ? { fragment: hash } : undefined;
  });
  useEffect(() => router.subscribe("onResolved", ({ toLocation }) => {
    if (toLocation.pathname === path) setRequest(toLocation.hash ? { fragment: toLocation.hash } : undefined);
  }), [router, path]);
  return request;
}

// The workspace keys this subtree by note. Comment drafts, presence, anchors and
// the editor ref must all belong to the same document for their entire lifetime.
export default function NoteContent({
  data, note, notice, details, actions, replies, focusRequest, preferences, mode, user, onChangeNote,
}: NoteContentProps) {
  const view = useRef<EditorView>(null);
  const notePath = `/${data.workspace.handle}/notes/${note.id}`;
  const headingRequest = useHeadingRequest(notePath);
  const [collabIssue, setCollabIssue] = useState<
    "none" | "offline" | "service"
  >("none");
  const [activeCommentThreadId, setActiveCommentThreadId] = useState<string | null>(null);
  const [commentScrollTarget, setCommentScrollTarget] = useState<{ threadId: string; version: number } | null>(null);
  const [commentDraft, setCommentDraft] = useState<CommentDraft | null>(null);
  const replyBuffer = useMemo(() => commentBuffer(replies, note.id, commentDraft, activeCommentThreadId),
    [replies, note.id, commentDraft, activeCommentThreadId]);
  const [pendingCommentConfirmation, setPendingCommentConfirmation] =
    useState<PendingCommentConfirmation | null>(null);
  const [presenceUsers, setPresenceUsers] = useState<Array<PresenceUser>>([]);
  const [resolvedCommentAnchors, setResolvedCommentAnchors] = useState<Array<ResolvedCommentAnchor> | null>(null);
  const optimisticNote = isOptimisticNoteId(note.id);
  const editable = note.permissions.canEditContent && !note.locked && !note.deletedAt;
  const canComment = Boolean(note.permissions.canComment && !note.deletedAt && !optimisticNote);
  const noteComments = useNoteComments({
    note,
    state: {
      activeThreadId: activeCommentThreadId,
      draft: commentDraft,
      setActiveThreadId: setActiveCommentThreadId,
      setDraft: setCommentDraft,
    },
    user,
    workspaceId: data.workspace.id,
  });
  const comments = noteComments.threads;
  const anchoredThreadIds = useMemo(
    () => resolvedCommentAnchors
      ? new Set(resolvedCommentAnchors.map((anchor) => anchor.threadId))
      : null,
    [resolvedCommentAnchors],
  );
  const openComments = useMemo(
    () => comments.filter((thread) =>
      !thread.resolvedAt &&
      (!anchoredThreadIds || anchoredThreadIds.has(thread.id) || anchoredThreadIds.has(thread.clientId ?? "")),
    ),
    [anchoredThreadIds, comments],
  );
  const resolvedComments = useMemo(
    () => comments.filter((thread) =>
      thread.resolvedAt &&
      (!anchoredThreadIds || anchoredThreadIds.has(thread.id) || anchoredThreadIds.has(thread.clientId ?? "")),
    ),
    [anchoredThreadIds, comments],
  );
  const refsQuery = useQuery({
    enabled: details.open && details.tab === "refs" && !optimisticNote && !note.deletedAt,
    queryFn: () => loadNoteRefs(note.workspaceId, note.id),
    queryKey: queryKeys.noteRefs(note.workspaceId, note.id),
  });
  const wikilinkTargets = useMemo(() => workspaceLinkTargets(data),
    [data.notes, data.folders, data.files, data.workspace.handle]);
  const linkFormat = useMemo<LinkFormatOptions>(() => ({
    currentFolderPath: buildFolderPath(note.parentFolderId ?? null, data.folders),
    path: data.workspace.config.links?.path ?? "absolute",
    syntax: data.workspace.config.links?.syntax ?? "wikilink",
  }), [note.parentFolderId, data.folders, data.workspace.config.links?.path, data.workspace.config.links?.syntax]);

  useEffect(() => {
    if (!activeCommentThreadId || !resolvedCommentAnchors) {
      return;
    }

    if (anchoredThreadIds?.has(activeCommentThreadId)) {
      return;
    }

    setActiveCommentThreadId(null);
    setCommentScrollTarget(null);
  }, [activeCommentThreadId, anchoredThreadIds, resolvedCommentAnchors]);

  useEffect(() => {
    if (!activeCommentThreadId && !commentDraft) {
      return;
    }

    function clearActiveThreadOnOutsidePointerDown(event: PointerEvent) {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) {
        return;
      }

      if (
        target.closest("[data-comments-menu]") ||
        target.closest("[data-slot='dropdown-menu-content']") ||
        target.closest("[data-comment-popover]") ||
        target.closest("[data-comment-thread-id]")
      ) {
        return;
      }

      setActiveCommentThreadId(null);
      setCommentDraft(null);
    }

    document.addEventListener("pointerdown", clearActiveThreadOnOutsidePointerDown);
    return () => {
      document.removeEventListener("pointerdown", clearActiveThreadOnOutsidePointerDown);
    };
  }, [activeCommentThreadId, commentDraft]);

  const openCommentDraft = useCallback((draft: CommentDraft) => {
    if (!canComment) {
      return;
    }

    setCommentDraft(draft);
    setActiveCommentThreadId(null);
  }, [canComment]);

  const selectCommentThread = useCallback((threadId: string) => {
    setCommentDraft(null);
    setActiveCommentThreadId(threadId);
  }, []);
  const selectCommentThreadFromMenu = useCallback((threadId: string) => {
    setCommentDraft(null);
    setActiveCommentThreadId(threadId);
    setCommentScrollTarget(current => ({ threadId, version: (current?.version ?? 0) + 1 }));
  }, []);
  const cancelCommentDraft = useCallback(() => {
    setCommentDraft(null);
  }, []);
  const closeCommentThread = useCallback(() => {
    setActiveCommentThreadId(null);
  }, []);
  const requestDeleteCommentMessage = useCallback((messageId: string) => {
    setPendingCommentConfirmation({ type: "delete-message", messageId });
  }, []);
  const { submit } = noteComments;
  const deleteCommentMessage = useCallback((messageId: string) => {
    void submit({ kind: "delete", messageId });
  }, [submit]);
  const editCommentMessage = useCallback((messageId: string, body: string) =>
    submit({ kind: "edit", messageId, body }), [submit]);
  const reopenCommentThread = useCallback((threadId: string) => {
    void submit({ kind: "resolve", threadId, resolved: false });
  }, [submit]);
  const resolveCommentThread = useCallback((threadId: string) => {
    void submit({ kind: "resolve", threadId, resolved: true });
  }, [submit]);
  const saveCommentDraft = useCallback(async (body: string) => {
    if (!commentDraft || !canComment) return false;
    return submit({ kind: "create", draft: commentDraft, body });
  }, [canComment, commentDraft, submit]);
  const sendCommentReply = useCallback(async (threadId: string, body: string) => {
    if (!canComment) return false;
    return submit({ kind: "reply", threadId, body });
  }, [canComment, submit]);
  const updateResolvedCommentAnchors = useCallback((next: Array<ResolvedCommentAnchor>) => {
    setResolvedCommentAnchors((current) => {
      if (current && sameResolvedCommentAnchors(current, next)) {
        return current;
      }

      return next;
    });
  }, []);

  const commentsRead = optimisticNote ? null : noteComments.query;
  const tabs = note.deletedAt ? undefined : {
    contents: <ContentsTab content={note.content} view={view} notePath={optimisticNote ? undefined : notePath} />,
    details: <MarkdownFileInfo note={note} folder={linkFormat.currentFolderPath ?? ""} workspace={data.workspace.name} />,
    refs: <ReferencesTab read={refsQuery} refsView={refsQuery.data ?? null} />,
    activity: (
      <ActivityTab
        key={note.id}
        userId={user.id}
        commentsRead={commentsRead}
        comments={[...openComments, ...resolvedComments]}
        note={note}
        resolvedAnchors={resolvedCommentAnchors ?? []}
        onSelectCommentThread={selectCommentThreadFromMenu}
        onShare={() => actions.onShare(note)}
      />
    ),
    comments: (
      <NoteCommentsTab
        read={commentsRead}
        comments={openComments}
        resolvedAnchors={resolvedCommentAnchors ?? []}
        resolvedComments={resolvedComments}
        onSelectCommentThread={selectCommentThreadFromMenu}
      />
    ),
  };
  const header = workspaceHeader({
    ...actions,
    folderPath: linkFormat.currentFolderPath,
    mode,
    collabIssue,
    commentCount: openComments.length,
    locked: Boolean(note.locked),
    note,
    notice,
    presenceUsers,
    statsLabel: editorStatsLabel(note, preferences.showEditorStats),
    workspaceHandle: data.workspace.handle,
  });

  return (
    <DocumentView
      editor={view}
      editable={editable}
      files={{ targets: wikilinkTargets, folder: linkFormat.currentFolderPath }}
      header={header}
      preview={false}
      panel={details}
      tabs={tabs}
    >
      {onScrollChange => (
        <>
          <WorkspaceEditor
            activeCommentThreadId={activeCommentThreadId}
            commentable={canComment}
            commentDraft={commentDraft}
            replyBuffer={replyBuffer}
            commentScrollTarget={commentScrollTarget}
            comments={comments}
            editable={editable}
            focusRequest={focusRequest}
            headingRequest={headingRequest}
            allowedFileCategories={data.workspace.config.files?.allowed}
            linkFormat={linkFormat}
            note={note}
            preferences={preferences}
            previews={mode.previews}
            onChange={onChangeNote}
            onCancelCommentDraft={cancelCommentDraft}
            onCloseCommentThread={closeCommentThread}
            onCollabIssueChange={setCollabIssue}
            onCommentDraft={openCommentDraft}
            onDeleteCommentMessage={requestDeleteCommentMessage}
            onEditCommentMessage={editCommentMessage}
            onPresenceChange={setPresenceUsers}
            onReopenCommentThread={reopenCommentThread}
            onResolvedCommentAnchorsChange={updateResolvedCommentAnchors}
            onResolveCommentThread={resolveCommentThread}
            onSaveCommentDraft={saveCommentDraft}
            onSelectCommentThread={selectCommentThread}
            onSendCommentReply={sendCommentReply}
            onScrollChange={onScrollChange}
            user={user}
            view={view}
            wikilinkTargets={wikilinkTargets}
          />
          {pendingCommentConfirmation ? (
            <Suspense fallback={null}>
              <CommentConfirmationDialog
                pending={pendingCommentConfirmation}
                onCancel={() => setPendingCommentConfirmation(null)}
                onConfirm={() => {
                  if (pendingCommentConfirmation.type === "delete-message") {
                    deleteCommentMessage(pendingCommentConfirmation.messageId);
                  }

                  setPendingCommentConfirmation(null);
                }}
              />
            </Suspense>
          ) : null}
        </>
      )}
    </DocumentView>
  );
}
