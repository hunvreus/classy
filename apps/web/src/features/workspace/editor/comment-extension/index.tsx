import { Facet, StateEffect, StateField, type Extension } from "@codemirror/state";
import {
  showTooltip,
  ViewPlugin,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from "@codemirror/view";
import * as Y from "yjs";

import type {
  ResolvedCommentAnchor,
} from "@/lib/workspace/types";
import {
  buildCommentDecorations,
  emptyDecorations,
  sameAnchors,
} from "@/features/workspace/editor/comment-extension/decorations";
import { CommentPopover } from "@/features/workspace/editor/comment-extension/popover";
import type {
  EditorCommentsOptions,
  PopoverState,
} from "@/features/workspace/editor/comment-extension/types";
import { resolveYjsTextRange } from "@/lib/editor/yjs-anchors";

const emptyOptions: EditorCommentsOptions = {
  activeThreadId: null,
  canComment: false,
  draft: null,
  threads: [],
  user: { email: null, handle: null, id: "", image: null, name: null },
  ydoc: null,
  onCancelDraft: () => {},
  onCloseThread: () => {},
  onDeleteMessage: () => {},
  onEditMessage: async () => false,
  onReopenThread: () => {},
  onResolveThread: () => {},
  onSaveDraft: async () => false,
  onSendReply: async () => false,
};

const refreshCommentsEffect = StateEffect.define<void>();

const commentsOptionsFacet = Facet.define<
  EditorCommentsOptions,
  EditorCommentsOptions
>({
  combine(values) {
    return values.at(-1) ?? emptyOptions;
  },
});

const commentsPopoverField = StateField.define<PopoverState | null>({
  create(state) {
    return resolvePopover(state.facet(commentsOptionsFacet));
  },
  update(value, transaction) {
    const next = resolvePopover(transaction.state.facet(commentsOptionsFacet));
    return samePopover(value, next) ? value : next;
  },
  provide: (field) =>
    showTooltip.from(field, value => value && ({
      pos: value.pos,
      end: value.end,
      create: createCommentView,
      strictSide: true,
    })),
});

// CodeMirror keys tooltip views by this function. Moving an anchor must not
// unmount the React composer or lose its unsent reply.
function createCommentView(view: EditorView): CommentPopover {
  return new CommentPopover(view,
    () => view.state.field(commentsPopoverField, false),
    () => view.state.facet(commentsOptionsFacet),
  );
}

const commentDecorations = ViewPlugin.define((view) => new CommentDecorations(view), {
  decorations: (plugin) => plugin.decorations,
  eventHandlers: {
    click(event, view) {
      // Wait for native selection so a drag can start inside a highlight.
      if (event.button !== 0 || !view.state.selection.main.empty) return false;
      const target = event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-comment-thread-id]")
        : null;
      const threadId = target?.dataset.commentThreadId;
      if (!threadId) {
        return false;
      }

      event.preventDefault();
      view.state.facet(commentsOptionsFacet).onSelectThread?.(threadId);
      return true;
    },
  },
});

export function editorCommentsExtension(options: EditorCommentsOptions): Extension {
  return [commentsOptionsFacet.of(options), commentsPopoverField, commentDecorations];
}

class CommentDecorations {
  decorations: DecorationSet = emptyDecorations();
  private anchors: Array<ResolvedCommentAnchor> | null = null;
  private disposed = false;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly ytext: Y.Text | null;
  private readonly ytextObserver: () => void;

  constructor(private readonly view: EditorView) {
    const options = view.state.facet(commentsOptionsFacet);
    this.ytext = options.ydoc?.getText("content") ?? null;
    this.ytextObserver = () => {
      const { draft, threads } = view.state.facet(commentsOptionsFacet);
      if (this.disposed || this.refreshTimer || (!draft && !threads.length)) {
        return;
      }

      this.refreshTimer = setTimeout(() => {
        this.refreshTimer = null;
        if (!this.disposed) {
          this.view.dispatch({ effects: refreshCommentsEffect.of(undefined) });
        }
      }, 0);
    };
    this.ytext?.observe(this.ytextObserver);
    this.rebuild();
  }

  update(update: ViewUpdate) {
    const receivedRefresh = update.transactions.some((transaction) =>
      transaction.effects.some((effect) => effect.is(refreshCommentsEffect)),
    );
    const optionsChanged =
      update.startState.facet(commentsOptionsFacet) !==
      update.state.facet(commentsOptionsFacet);

    if (update.docChanged) {
      this.decorations = this.decorations.map(update.changes);
    }

    if (receivedRefresh || optionsChanged) {
      this.rebuild();
    }
  }

  destroy() {
    this.disposed = true;
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    this.ytext?.unobserve(this.ytextObserver);
  }

  private rebuild() {
    const options = this.view.state.facet(commentsOptionsFacet);
    if (!options.ydoc || options.threads.length === 0) {
      this.decorations = emptyDecorations();
      this.emitAnchors([]);
      return;
    }

    const ytext = options.ydoc.getText("content");
    const { anchors, decorations } = buildCommentDecorations(
      options.ydoc,
      ytext,
      options.threads,
      options.activeThreadId,
    );
    this.decorations = decorations;
    this.emitAnchors(anchors);
  }

  private emitAnchors(next: Array<ResolvedCommentAnchor>) {
    const options = this.view.state.facet(commentsOptionsFacet);
    if (this.anchors && sameAnchors(this.anchors, next)) {
      return;
    }

    this.anchors = next;
    queueMicrotask(() => {
      if (!this.disposed) {
        options.onResolvedAnchorsChange?.(next);
      }
    });
  }
}

function resolvePopover(options: EditorCommentsOptions): PopoverState | null {
  if (!options.ydoc) {
    return null;
  }

  const ytext = options.ydoc.getText("content");
  if (options.draft) {
    const range = resolveYjsTextRange(
      options.ydoc,
      ytext,
      options.draft.anchorStart,
      options.draft.anchorEnd,
      { allowCollapsed: true },
    );
    return range
      ? {
          end: range.to,
          id: `${options.draft.anchorStart}:${options.draft.anchorEnd}`,
          kind: "draft",
          pos: range.from,
        }
      : null;
  }

  if (!options.activeThreadId) {
    return null;
  }

  const thread = options.threads.find(
    (item) => item.id === options.activeThreadId,
  );
  if (!thread) {
    return null;
  }

  const range = resolveYjsTextRange(
    options.ydoc,
    ytext,
    thread.anchorStart,
    thread.anchorEnd,
  );
  return range
    ? { end: range.to, id: thread.id, kind: "thread", pos: range.from }
    : null;
}

function samePopover(
  first: PopoverState | null,
  second: PopoverState | null,
) {
  if (!first || !second) {
    return first === second;
  }

  return (
    first.id === second.id &&
    first.kind === second.kind &&
    first.pos === second.pos &&
    first.end === second.end
  );
}
