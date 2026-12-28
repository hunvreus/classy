import { describe, expect, it } from "vitest";

import { orderCommentThreads } from "@/features/workspace/details/details-sidebar-comments";
import type { CommentThread, ResolvedCommentAnchor } from "@/lib/workspace/types";

describe("orderCommentThreads", () => {
  it("keeps threads whose anchors are not resolved in the current client", () => {
    const unresolved = commentThread("unresolved", "2026-07-14T07:21:24.579Z");
    const resolved = commentThread("resolved", "2026-07-14T07:22:24.579Z");
    const anchors: Array<ResolvedCommentAnchor> = [
      { threadId: resolved.id, from: 10, to: 20, text: "Selected text" },
    ];

    expect(orderCommentThreads([unresolved, resolved], anchors).map((thread) => thread.id))
      .toEqual([resolved.id, unresolved.id]);
  });
});

function commentThread(id: string, createdAt: string): CommentThread {
  const user = {
    email: `${id}@example.com`,
    handle: id,
    id: `user-${id}`,
    image: null,
    name: id,
  };

  return {
    anchorEnd: `${id}-end`,
    anchorStart: `${id}-start`,
    createdAt,
    createdBy: user,
    createdText: "Selected text",
    id,
    messages: [],
    noteId: "note-1",
    resolvedAt: null,
    resolvedBy: null,
    resolvedByUserId: null,
    updatedAt: createdAt,
  };
}
