import * as Y from "yjs";

import {
  encodeYjsRelativePosition,
  YJS_RANGE_END_ASSOC,
  YJS_RANGE_START_ASSOC,
} from "@/lib/editor/yjs-anchors";
import type { CommentDraft } from "@/lib/workspace/types";

type CommentDraftSelection = {
  from: number;
  selectedText: string;
  to: number;
  ydoc: Y.Doc;
};

export function createCommentDraftFromYjsSelection({
  from,
  selectedText,
  to,
  ydoc,
}: CommentDraftSelection): CommentDraft | null {
  if (from === to) {
    return null;
  }

  const ytext = ydoc.getText("content");
  return {
    anchorStart: encodeYjsRelativePosition(
      Y.createRelativePositionFromTypeIndex(
        ytext,
        from,
        YJS_RANGE_START_ASSOC,
      ),
    ),
    anchorEnd: encodeYjsRelativePosition(
      Y.createRelativePositionFromTypeIndex(
        ytext,
        to,
        YJS_RANGE_END_ASSOC,
      ),
    ),
    selectedText,
  };
}

// Relative anchors identify the same selection after a peer inserts text above it.
// Only nonempty, unsent text lives in the workspace's private in-memory map.
export function commentBuffer(replies: Map<string, string>, noteId: string, draft: CommentDraft | null, threadId: string | null) {
  if (!draft && !threadId) return;
  const key = draft ? [noteId, draft.anchorStart, draft.anchorEnd] : [noteId, threadId];
  const id = JSON.stringify(key);
  return {
    get current() { return replies.get(id) ?? ""; },
    set current(value: string) {
      if (value) replies.set(id, value);
      else replies.delete(id);
    },
  };
}
