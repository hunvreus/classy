import type { ScrollChange } from "../scroll";
import { openCollabSession } from "@/lib/collab/api";
import { draftNotices, useDraftReview } from "./draft-review";
import { DocumentEditor, type EditorSession } from "./document-editor";
import { EditorView } from "@codemirror/view";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useContext, useEffect, useEffectEvent, useMemo, useReducer, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { headingLine } from "@/lib/editor/headings";
import { scrollToLine } from "./setup";
import type * as Y from "yjs";
import { editorReady } from "@/lib/offline/install";
import { protectPendingWork } from "@/lib/pending-work";
import { waitForEntryWrites } from "../state/tree-state";
import { RecentWriters } from "./writer-scope";
import { connectNote } from "./note-connection";
import { previewFilesChanged } from "@/lib/editor/live-preview";

import type {
  CommentDraft,
  CommentThread,
  Note,
  ResolvedCommentAnchor,
  WorkspaceUser,
} from "@/lib/workspace/types";
import type { LinkFormatOptions } from "@/lib/editor/link-format";
import { markPerf, measurePerf } from "@/lib/perf";
import { queryKeys } from "@/lib/query";
import type { AllowedFileCategories } from "@/lib/workspace/file-types";
import type { EditorPreferences, EditorPreviewPreferences } from "@/lib/user/config";
import { editorCommentsExtension } from "./comment-extension";
import { useEditorCompartment } from "./use-editor-compartment";
import { loadImage } from "@/lib/editor/file-embed";
import { noteImages } from "@/lib/offline/images";
import { editorExtensions } from "@/lib/editor/extensions";
import { workspaceHeadings } from "@/lib/editor/heading-search";
import { sameEmbed, type WikilinkTarget } from "@/lib/editor/link-format";
import type { PresenceUser } from "./collab-utils";
import {
  resolveYjsTextRange,
} from "@/lib/editor/yjs-anchors";
import { createCommentDraftFromYjsSelection } from "@/features/workspace/editor/comment-drafts";
import { classyCollab } from "@/vendor/y-codemirror-next/classy-collab";

type WorkspaceEditorProps = {
  activeCommentThreadId: string | null;
  commentable: boolean;
  commentDraft: CommentDraft | null;
  comments: Array<CommentThread>;
  commentScrollTarget: { threadId: string; version: number } | null;
  editable: boolean;
  focusRequest: { noteId: string; version: number } | null;
  headingRequest?: { fragment: string };
  allowedFileCategories?: Partial<AllowedFileCategories> | null;
  linkFormat: LinkFormatOptions;
  note: Note;
  preferences: EditorPreferences;
  previews: EditorPreviewPreferences;
  view: RefObject<EditorView | null>;
  wikilinkTargets: WikilinkTarget[];
  onChange: (
    noteId: string,
    content: string,
    meta: { source: "local" | "remote"; persistence: "ws" },
  ) => void;
  onCollabIssueChange: (issue: "none" | "offline" | "service") => void;
  onCancelCommentDraft: () => void;
  onCloseCommentThread: () => void;
  onCommentDraft: (draft: CommentDraft) => void;
  onDeleteCommentMessage: (messageId: string) => void;
  onEditCommentMessage: (messageId: string, body: string) => Promise<boolean>;
  onPresenceChange: (users: Array<PresenceUser>) => void;
  onReopenCommentThread: (threadId: string) => void;
  onResolvedCommentAnchorsChange: (anchors: Array<ResolvedCommentAnchor>) => void;
  onResolveCommentThread: (threadId: string) => void;
  onSaveCommentDraft: (body: string) => Promise<boolean>;
  onSelectCommentThread: (threadId: string) => void;
  onSendCommentReply: (threadId: string, body: string) => Promise<boolean>;
  onScrollChange: ScrollChange;
  user: WorkspaceUser;
};

export function WorkspaceEditor({
  activeCommentThreadId,
  commentable,
  commentDraft,
  comments,
  commentScrollTarget,
  editable,
  focusRequest,
  headingRequest,
  allowedFileCategories,
  linkFormat,
  note,
  preferences,
  previews,
  onChange,
  onCancelCommentDraft,
  onCloseCommentThread,
  onCollabIssueChange,
  onCommentDraft,
  onDeleteCommentMessage,
  onEditCommentMessage,
  onPresenceChange,
  onReopenCommentThread,
  onResolvedCommentAnchorsChange,
  onResolveCommentThread,
  onSaveCommentDraft,
  onSelectCommentThread,
  onSendCommentReply,
  onScrollChange,
  user,
  view: viewRef,
  wikilinkTargets,
}: WorkspaceEditorProps) {
  const queryClient = useQueryClient();
  const [connection, reconnect] = useReducer((n: number) => n + 1, 0);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const view = viewRef.current;
    if (!headingRequest || !view) return;
    const line = headingLine(view.state.doc.toString(), headingRequest.fragment);
    if (line) scrollToLine(view, line);
    else if (ready) toast.error("Heading not found.");
  }, [headingRequest, ready, viewRef]);
  const propertyWarning = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => {
    propertyWarning.current?.();
    propertyWarning.current = undefined;
  }, [user.id, note.id]);

  const resumeAt = useRef<{
    note: string;
    anchor: number;
    head: number;
    scroll: number;
    focused: boolean;
  } | null>(null);
  const lastCommentScrollTargetRef = useRef<string | null>(null);
  const onNoteChange = useEffectEvent(onChange);
  const onCommentDraftRef = useRef(onCommentDraft);
  const publishPresence = useEffectEvent(onPresenceChange);
  const onResolvedCommentAnchorsChangeRef = useRef(onResolvedCommentAnchorsChange);
  const onSelectCommentThreadRef = useRef(onSelectCommentThread);
  const wikilinkTargetsRef = useRef(wikilinkTargets);
  const images = useMemo(() => noteImages(user.id, note.workspaceId, () => wikilinkTargetsRef.current),
    [user.id, note.workspaceId, note.id, connection]);
  const ydocRef = useRef<Y.Doc | null>(null);
  const { review, dialog } = useDraftReview();
  const rechecking = useRef<string | null>(null);
  const collabIssueRef = useRef<"none" | "offline" | "service">("none");
  const handledFocusRequestRef = useRef<string | null>(null);
  useEffect(() => {
    onCommentDraftRef.current = onCommentDraft;
  }, [onCommentDraft]);

  useEffect(() => {
    onResolvedCommentAnchorsChangeRef.current = onResolvedCommentAnchorsChange;
  }, [onResolvedCommentAnchorsChange]);

  useEffect(() => {
    onSelectCommentThreadRef.current = onSelectCommentThread;
  }, [onSelectCommentThread]);

  const createCommentDraftFromSelection = useCallback((view: EditorView) => {
    const ydoc = ydocRef.current;
    if (!ydoc) {
      return false;
    }

    const selection = view.state.selection.main;
    if (selection.empty) {
      return false;
    }

    const draft = createCommentDraftFromYjsSelection({
      from: selection.from,
      selectedText: view.state.doc.sliceString(selection.from, selection.to),
      to: selection.to,
      ydoc,
    });
    if (!draft) {
      return false;
    }

    onCommentDraftRef.current(draft);
    return true;
  }, []);

  useEffect(() => {
    const previous = wikilinkTargetsRef.current;
    wikilinkTargetsRef.current = wikilinkTargets;
    if (previous.length !== wikilinkTargets.length || wikilinkTargets.some((item, index) => {
      const prior = previous[index];
      return item.label !== prior.label || item.kind !== prior.kind || item.path !== prior.path || !sameEmbed(item, prior);
    })) viewRef.current?.dispatch({ effects: previewFilesChanged.of() });
  }, [wikilinkTargets, viewRef]);

  // A request can arrive before or after the live binding. Check the latest
  // request at paint time so a dismissed request cannot focus a different note.
  const focusRequestedNote = useEffectEvent((id: string) => {
    const view = viewRef.current;
    if (!view || view.state.readOnly || note.id !== id || focusRequest?.noteId !== id) return;
    const key = `${id}:${focusRequest.version}`;
    if (handledFocusRequestRef.current === key || isEditableElement(document.activeElement)) return;
    handledFocusRequestRef.current = key;
    markPerf("workspace.note.editor-focus", { key });
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    view.contentDOM.focus({ preventScroll: true });
  });

  useEffect(() => {
    const id = focusRequest?.noteId;
    if (!id || id !== note.id) return;
    const frame = requestAnimationFrame(() => focusRequestedNote(id));
    return () => cancelAnimationFrame(frame);
  }, [focusRequest?.noteId, focusRequest?.version, note.id]);

  const headings = useMemo(() => workspaceHeadings(note.workspaceId, note.id), [note.workspaceId, note.id]);
  const buildTools = useCallback((canEdit: boolean) => {
    const targets = () => wikilinkTargetsRef.current;
    return {
      links: { targets, format: linkFormat, headings },
      commentEnabled: commentable && preferences.commentToolbarEnabled,
      onComment: commentable ? createCommentDraftFromSelection : undefined,
      markdown: editorExtensions({
        allowedFileCategories,
        canEdit,
        getWikilinkTargets: targets,
        headings,
        linkFormat,
        noteId: note.id,
        previews,
        workspaceId: note.workspaceId,
      }),
    };
  }, [
    allowedFileCategories, preferences.commentToolbarEnabled, commentable, createCommentDraftFromSelection,
    headings, linkFormat, note.id, note.workspaceId, previews,
  ]);
  // Keep unsent text through view replacement, scoped to the open composer.
  const replyBuffer = useMemo(() => ({ current: "" }), [note.id, activeCommentThreadId, commentDraft]);
  const buildComments = useCallback((ydoc: Y.Doc | null) => editorCommentsExtension({
    activeThreadId: activeCommentThreadId,
    canComment: commentable,
    draft: commentDraft,
    replyBuffer,
    threads: comments,
    user,
    ydoc,
    onCancelDraft: onCancelCommentDraft,
    onCloseThread: onCloseCommentThread,
    onDeleteMessage: onDeleteCommentMessage,
    onEditMessage: onEditCommentMessage,
    onReopenThread: onReopenCommentThread,
    onResolvedAnchorsChange: onResolvedCommentAnchorsChangeRef.current,
    onResolveThread: onResolveCommentThread,
    onSaveDraft: onSaveCommentDraft,
    onSelectThread: onSelectCommentThreadRef.current,
    onSendReply: onSendCommentReply,
  }), [
    activeCommentThreadId,
    commentable,
    commentDraft,
    replyBuffer,
    comments,
    note.id,
    onCancelCommentDraft,
    onCloseCommentThread,
    onDeleteCommentMessage,
    onEditCommentMessage,
    onReopenCommentThread,
    onResolveCommentThread,
    onSaveCommentDraft,
    onSelectCommentThread,
    onSendCommentReply,
    user,
  ]);
  const commentTools = useEditorCompartment(viewRef, ydocRef, buildComments);

  const scope = useContext(RecentWriters);
  const binding = useRef<ReturnType<typeof connectNote> | null>(null);
  useEffect(() => { binding.current?.checkAccess(note.locked); }, [note.locked]);
  const reportIssue = useEffectEvent((issue: "none" | "offline" | "service") => {
    if (collabIssueRef.current === issue) return;
    collabIssueRef.current = issue;
    onCollabIssueChange(issue);
  });

  const startConnection = useEffectEvent((editor: EditorSession, refreshLock: () => void) => {
    const noteId = note.id;
    const notices = draftNotices(noteId);
    const current = connectNote(note, {
      scope,
      images,
      refreshLock,
      notices,
      userId: user.id,
      openingSession: Boolean(queryClient.getQueryState(queryKeys.collabSession(noteId))),
      openSession: signal => openCollabSession(queryClient, note, user.id, signal),
      review,
      // The sidebar reflects a lock immediately. A session fetched before
      // its PATCH settles would still carry the previous access level.
      recheck: rechecking.current === noteId
        ? signal => waitForEntryWrites(queryClient, queryKeys.workspaceEntries(note.workspaceId), signal)
        : undefined,
      status: reportIssue,
      presence: publishPresence,
      change: (text, source) => onNoteChange(noteId, text, { source, persistence: "ws" }),
      offline() {
        if (viewRef.current) viewRef.current.dom.dataset.offline = "true";
      },
      lock(reason) {
        editor.lock(loadImage.of(images.preview));
        rechecking.current = noteId;
        if (reason === "login") {
          const redirect = window.location.pathname + window.location.search + window.location.hash;
          window.location.assign("/login?redirect=" + encodeURIComponent(redirect));
        } else if (reason === "denied") {
          void queryClient.invalidateQueries({ queryKey: queryKeys.note(note.workspaceId, noteId) });
        }
      },
      reconnect() {
        const view = viewRef.current;
        if (!view) return;
        const { anchor, head } = view.state.selection.main;
        resumeAt.current = {
          note: noteId, anchor, head, scroll: view.scrollDOM.scrollTop, focused: view.hasFocus,
        };
        reconnect();
      },
      bind(state) {
        const { mode, content, ydoc } = state;
        // A lock recheck already has the last visible text, which can be
        // newer than the note snapshot in the workspace query.
        if (mode === "snapshot" && viewRef.current) return;
        if (mode !== "snapshot") rechecking.current = null;
        ydocRef.current = ydoc;
        const binding = state.mode === "live"
          ? classyCollab(state.ydoc.getText("content"), state.provider.awareness)
          : null;
        const view = editor.open(content, {
          mode,
          extensions: [loadImage.of(images.preview), commentTools.of(ydoc), binding ?? []],
        });
        if (mode !== "snapshot") {
          setReady(true);
          editorReady();
        }
        delete view.dom.dataset.offline;
        measurePerf("workspace.note.editor-mounted", "workspace.note.select", { mode, noteId });
        if (!view.state.readOnly) requestAnimationFrame(() => focusRequestedNote(noteId));
        const saved = resumeAt.current;
        if (saved && mode !== "snapshot") {
          resumeAt.current = null;
          if (saved.note === noteId) {
            view.dispatch({ selection: {
              anchor: Math.min(saved.anchor, content.length),
              head: Math.min(saved.head, content.length),
            } });
            view.scrollDOM.scrollTop = saved.scroll;
            if (saved.focused && document.activeElement === document.body) view.focus();
          }
        }
      },
    });
    binding.current = current;
    return () => {
      binding.current = null;
      current.dispose();
      notices.dismiss();
      queryClient.removeQueries({ exact: true, queryKey: queryKeys.collabSession(noteId) });
      ydocRef.current = null;
    };
  });

  const connect = useCallback((editor: EditorSession) => {
    // Lock toggles stay within one visit. Network recovery and navigation
    // still open a new editor and revalidate file access.
    function refreshLock() {
      dispose();
      dispose = startConnection(editor, refreshLock);
    }
    let dispose = startConnection(editor, refreshLock);
    return () => dispose();
  }, [images, scope, connection, review, note.id, note.deletedAt, commentTools, user.id, viewRef, queryClient]);

  useEffect(() => {
    const view = viewRef.current;
    const ydoc = ydocRef.current;
    if (!view || !ydoc || !commentScrollTarget) {
      return;
    }

    const targetKey = `${commentScrollTarget.threadId}:${commentScrollTarget.version}`;
    if (lastCommentScrollTargetRef.current === targetKey) {
      return;
    }

    const thread = comments.find((item) => item.id === commentScrollTarget.threadId);
    if (!thread) {
      return;
    }

    const ytext = ydoc.getText("content");
    const range = resolveYjsTextRange(ydoc, ytext, thread.anchorStart, thread.anchorEnd);
    if (!range) {
      return;
    }

    view.dispatch({
      effects: EditorView.scrollIntoView(range.from, { y: "center" }),
    });
    lastCommentScrollTargetRef.current = targetKey;
  }, [commentScrollTarget, comments, viewRef]);

  return (
    <>
      <DocumentEditor
        key={user.id}
        documentKey={`workspace:${note.workspaceId}:${note.id}`}
        view={viewRef}
        connect={connect}
        onEdit={(_, pending) => {
          if (pending) propertyWarning.current ??= protectPendingWork("note");
          else {
            propertyWarning.current?.();
            propertyWarning.current = undefined;
          }
        }}
        editable={editable}
        markdown
        visual={previews.markdown}
        preferences={preferences}
        tools={buildTools}
        files={{ targets: wikilinkTargets, format: linkFormat, categories: allowedFileCategories }}
        onScrollChange={onScrollChange}
      />
      {dialog}
    </>
  );
}

function isEditableElement(element: Element | null) {
  if (!element) {
    return false;
  }

  const tagName = element.tagName.toLowerCase();
  return tagName === "input" || tagName === "textarea" || element.getAttribute("contenteditable") === "true";
}
