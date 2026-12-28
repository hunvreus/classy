import type {
  CommentDraft,
  CommentThread,
  ResolvedCommentAnchor,
  WorkspaceUser,
} from "@/lib/workspace/types";
import type * as Y from "yjs";

export type EditorCommentsOptions = {
  activeThreadId: string | null;
  canComment: boolean;
  draft: CommentDraft | null;
  replyBuffer?: { current: string };
  threads: Array<CommentThread>;
  user: WorkspaceUser;
  ydoc: Y.Doc | null;
  onCancelDraft: () => void;
  onCloseThread: () => void;
  onDeleteMessage: (messageId: string) => void;
  onEditMessage: (messageId: string, body: string) => Promise<boolean>;
  onReopenThread: (threadId: string) => void;
  onResolvedAnchorsChange?: (anchors: Array<ResolvedCommentAnchor>) => void;
  onResolveThread: (threadId: string) => void;
  onSaveDraft: (body: string) => Promise<boolean>;
  onSelectThread?: (threadId: string) => void;
  onSendReply: (threadId: string, body: string) => Promise<boolean>;
};

export type PopoverState = {
  end: number;
  id: string;
  kind: "draft" | "thread";
  pos: number;
};
