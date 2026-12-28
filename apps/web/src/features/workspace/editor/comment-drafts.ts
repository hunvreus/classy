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
