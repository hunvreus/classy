import { centeredRange } from "@/lib/editor/range-rect";
import { useLayoutEffect } from "react";
import { repositionTooltips, type EditorView, type TooltipView, type ViewUpdate } from "@codemirror/view";
import { createRoot, type Root } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { ThreadCard } from "@/features/workspace/comments/thread-card";
import type {
  EditorCommentsOptions,
  PopoverState,
} from "@/features/workspace/editor/comment-extension/types";

export class CommentPopover implements TooltipView {
  dom: HTMLElement;
  offset = { x: 0, y: 8 };
  private root: Root;
  private enteringTimer: number | null = null;
  private opened = false;

  constructor(
    private readonly view: EditorView,
    private readonly current: () => PopoverState | null | undefined,
    private readonly getOptions: () => EditorCommentsOptions,
  ) {
    this.dom = document.createElement("div");
    this.dom.className = "cm-commentPopover";
    this.dom.dataset.commentPopover = "true";
    this.dom.addEventListener("mousedown", (event) => event.stopPropagation());
    this.root = createRoot(this.dom);
    this.render();
  }

  getCoords() {
    const { pos: from, end: to } = this.current()!;
    const { offset, coords } = centeredRange(this.view, { from, to }, this.dom);
    this.offset = offset;
    return coords;
  }

  positioned() {
    if (this.opened) {
      return;
    }

    this.opened = true;
    this.dom.dataset.state = "open";
    this.dom.dataset.entering = "true";
    this.enteringTimer = window.setTimeout(() => {
      delete this.dom.dataset.entering;
      this.enteringTimer = null;
    }, 120);
  }

  update(update: ViewUpdate) {
    if (update.transactions.length) this.render();
  }

  destroy() {
    if (this.enteringTimer) {
      window.clearTimeout(this.enteringTimer);
      this.enteringTimer = null;
    }
    this.root.unmount();
  }

  private render() {
    const value = this.current();
    if (!value) return;
    this.root.render(
      <CommentPopoverContent key={value.kind + ":" + value.id} view={this.view} options={this.getOptions()} />,
    );
  }
}

function CommentPopoverContent({
  options,
  view,
}: {
  options: EditorCommentsOptions;
  view: EditorView;
}) {
  useLayoutEffect(() => repositionTooltips(view), [view]);
  const thread = options.activeThreadId
    ? (options.threads.find((item) => item.id === options.activeThreadId) ??
      null)
    : null;

  if (options.draft) {
    return (
      <TooltipProvider>
        <ThreadCard
          autoFocusComposer
          replyBuffer={options.replyBuffer}
          canComment={options.canComment}
          composerPlaceholder="Add a comment..."
          resolved={false}
          submitLabel="Save"
          thread={null}
          user={options.user}
          onClose={options.onCancelDraft}
          onDeleteMessage={options.onDeleteMessage}
          onEditMessage={options.onEditMessage}
          onReopen={() => {}}
          onResolve={() => {}}
          onSubmit={options.onSaveDraft}
        />
      </TooltipProvider>
    );
  }

  if (!thread) {
    return null;
  }

  return (
    <TooltipProvider>
      <ThreadCard
        replyBuffer={options.replyBuffer}
        canComment={options.canComment}
        resolved={Boolean(thread.resolvedAt)}
        thread={thread}
        user={options.user}
        onClose={options.onCloseThread}
        onDeleteMessage={options.onDeleteMessage}
        onEditMessage={options.onEditMessage}
        onReopen={() => options.onReopenThread(thread.id)}
        onResolve={() => options.onResolveThread(thread.id)}
        onSubmit={(reply) => options.onSendReply(thread.id, reply)}
      />
    </TooltipProvider>
  );
}
