import { RangeSetBuilder } from "@codemirror/state";
import { Decoration, type DecorationSet } from "@codemirror/view";
import type * as Y from "yjs";

import type {
  CommentThread,
  ResolvedCommentAnchor,
} from "@/lib/workspace/types";
import { resolveYjsTextRange } from "@/lib/editor/yjs-anchors";

export function buildCommentDecorations(
  ydoc: Y.Doc,
  ytext: Y.Text,
  threads: Array<CommentThread>,
  activeThreadId: string | null,
) {
  const text = ytext.toString();
  const anchors: Array<ResolvedCommentAnchor> = [];
  const ranges: Array<{ from: number; to: number; thread: CommentThread }> = [];

  for (const thread of threads) {
    const range = resolveYjsTextRange(
      ydoc,
      ytext,
      thread.anchorStart,
      thread.anchorEnd,
    );
    if (!range) {
      continue;
    }

    if (!thread.resolvedAt || activeThreadId === thread.id) {
      ranges.push({ ...range, thread });
    }
    anchors.push({
      threadId: thread.id,
      from: range.from,
      to: range.to,
      text: text.slice(range.from, range.to),
    });
  }

  const builder = new RangeSetBuilder<Decoration>();
  for (const range of ranges.sort(
    (first, second) => first.from - second.from || first.to - second.to,
  )) {
    const active = activeThreadId === range.thread.id;
    builder.add(
      range.from,
      range.to,
      Decoration.mark({
        inclusiveEnd: false,
        inclusiveStart: false,
        attributes: {
          "data-comment-thread-id": range.thread.id,
        },
        class: active
          ? "cm-commentRange cm-commentRange-active"
          : "cm-commentRange",
      }),
    );
  }

  return { anchors, decorations: builder.finish() as DecorationSet };
}

export function emptyDecorations() {
  return new RangeSetBuilder<Decoration>().finish() as DecorationSet;
}

export function sameAnchors(
  first: Array<ResolvedCommentAnchor>,
  second: Array<ResolvedCommentAnchor>,
) {
  if (first.length !== second.length) {
    return false;
  }

  for (let index = 0; index < first.length; index += 1) {
    const left = first[index];
    const right = second[index];
    if (
      left.threadId !== right.threadId ||
      left.from !== right.from ||
      left.to !== right.to ||
      left.text !== right.text
    ) {
      return false;
    }
  }

  return true;
}
