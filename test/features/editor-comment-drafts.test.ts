import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import { commentBuffer, createCommentDraftFromYjsSelection } from "@/features/workspace/editor/comment-drafts";
import { resolveYjsTextRange } from "@/lib/editor/yjs-anchors";

describe("editor comment drafts", () => {
  it("creates anchors that resolve to the selected Yjs text range", () => {
    const ydoc = new Y.Doc();
    const ytext = ydoc.getText("content");
    ytext.insert(0, "hello collaborative world");

    const draft = createCommentDraftFromYjsSelection({
      from: 6,
      selectedText: "collaborative",
      to: 19,
      ydoc,
    });

    expect(draft).not.toBeNull();
    expect(draft?.selectedText).toBe("collaborative");
    expect(
      resolveYjsTextRange(
        ydoc,
        ytext,
        draft?.anchorStart ?? "",
        draft?.anchorEnd ?? "",
      ),
    ).toEqual({ from: 6, to: 19 });
  });

  it("keeps unsent text isolated by workspace session, note, anchor and thread", () => {
    const replies = new Map<string, string>();
    const doc = new Y.Doc();
    const text = doc.getText("content");
    text.insert(0, "hello world");
    const draft = (from: number) => createCommentDraftFromYjsSelection({
      from, to: from + 5, selectedText: "world", ydoc: doc,
    })!;
    const first = commentBuffer(replies, "a", draft(6), null)!;
    first.current = "private";
    text.insert(0, "prefix");
    const reopened = commentBuffer(replies, "a", draft(12), null)!;
    expect(reopened.current).toBe("private");
    expect(commentBuffer(replies, "a", draft(6), null)?.current).toBe("");
    expect(commentBuffer(replies, "b", draft(12), null)?.current).toBe("");
    expect(commentBuffer(new Map(), "a", draft(12), null)?.current).toBe("");
    const reply = commentBuffer(replies, "a", null, "thread")!;
    expect(reply.current).toBe("");
    reply.current = "reply";
    expect(commentBuffer(replies, "a", null, "thread")?.current).toBe("reply");
    expect(commentBuffer(replies, "a", null, "other")?.current).toBe("");
    reopened.current = "";
    reply.current = "";
    expect(replies.size).toBe(0);
    doc.destroy();
  });

  it("does not create a draft for an empty selection", () => {
    const ydoc = new Y.Doc();
    ydoc.getText("content").insert(0, "hello");

    expect(
      createCommentDraftFromYjsSelection({
        from: 2,
        selectedText: "",
        to: 2,
        ydoc,
      }),
    ).toBeNull();
  });
});
