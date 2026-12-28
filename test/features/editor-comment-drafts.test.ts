import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import { createCommentDraftFromYjsSelection } from "@/features/workspace/editor/comment-drafts";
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
