import type { CommentDraft, CommentThread } from "@/lib/workspace/types";
import { fetchJson } from "@/lib/http";

export function loadComments(workspaceId: string, noteId: string) {
  return fetchJson<{ threads: Array<CommentThread> }>(
    commentsPath(workspaceId, noteId),
  );
}

export function createCommentThread(
  workspaceId: string,
  noteId: string,
  input: CommentDraft & { body: string },
) {
  return fetchJson<CommentThread>(commentsPath(workspaceId, noteId), {
    body: JSON.stringify({
      anchorStart: input.anchorStart,
      anchorEnd: input.anchorEnd,
      body: input.body,
      createdText: input.selectedText,
    }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
}

export function createCommentMessage(
  workspaceId: string,
  noteId: string,
  threadId: string,
  body: string,
) {
  return fetchJson<CommentThread>(commentsPath(workspaceId, noteId), {
    body: JSON.stringify({ body, threadId }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
}

export function resolveCommentThread(workspaceId: string, noteId: string, threadId: string) {
  return fetchJson<void>(commentsPath(workspaceId, noteId), {
    body: JSON.stringify({ resolved: true, threadId }),
    headers: { "Content-Type": "application/json" },
    method: "PATCH",
  });
}

export function reopenCommentThread(workspaceId: string, noteId: string, threadId: string) {
  return fetchJson<void>(commentsPath(workspaceId, noteId), {
    body: JSON.stringify({ resolved: false, threadId }),
    headers: { "Content-Type": "application/json" },
    method: "PATCH",
  });
}

export function updateCommentMessage(
  workspaceId: string,
  noteId: string,
  messageId: string,
  body: string,
) {
  return fetchJson<CommentThread>(commentsPath(workspaceId, noteId), {
    body: JSON.stringify({ body, messageId }),
    headers: { "Content-Type": "application/json" },
    method: "PATCH",
  });
}

export function deleteCommentMessage(workspaceId: string, noteId: string, messageId: string) {
  return fetchJson<{ threadId: string }>(commentsPath(workspaceId, noteId), {
    body: JSON.stringify({ messageId }),
    headers: { "Content-Type": "application/json" },
    method: "DELETE",
  });
}

function commentsPath(workspaceId: string, noteId: string) {
  return `/api/workspaces/${workspaceId}/notes/${noteId}/comments`;
}
