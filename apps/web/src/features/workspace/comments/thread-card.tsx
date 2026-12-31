import { Undo2 } from "@/components/icons";
import { useLayoutEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Composer } from "@/features/workspace/comments/composer";
import { CommentMessageView } from "@/features/workspace/comments/message";
import type {
  CommentThread,
  WorkspaceUser,
} from "@/lib/workspace/types";

type ThreadCardProps = {
  autoFocusComposer?: boolean;
  canComment: boolean;
  composerPlaceholder?: string;
  replyBuffer?: { current: string };
  resolved: boolean;
  submitLabel?: string;
  thread: CommentThread | null;
  user: WorkspaceUser;
  onDeleteMessage: (messageId: string) => void;
  onEditMessage: (messageId: string, body: string) => Promise<boolean>;
  onClose: () => void;
  onReopen: () => void;
  onResolve: () => void;
  onSubmit: (body: string) => Promise<boolean>;
};

export function ThreadCard({
  autoFocusComposer,
  canComment,
  composerPlaceholder = "Reply...",
  replyBuffer,
  resolved,
  submitLabel = "Reply",
  thread,
  user,
  onDeleteMessage,
  onEditMessage,
  onClose,
  onReopen,
  onResolve,
  onSubmit,
}: ThreadCardProps) {
  const [sending, setSending] = useState(false);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [reply, updateReply] = useState(() => replyBuffer?.current ?? "");
  function setReply(text: string) {
    if (replyBuffer) replyBuffer.current = text;
    updateReply(text);
  }
  const messagesRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const messages = messagesRef.current;
    if (!messages) {
      return;
    }

    messages.scrollTop = messages.scrollHeight;
  }, [thread?.id, thread?.messages.length]);

  function requestEdit(messageId: string) {
    setEditingMessageId(messageId);
  }

  return (
    <div className="cm-commentPopoverCard">
      {thread ? (
        <div
          className="cm-commentThreadMessages space-y-4 p-2.5"
          ref={messagesRef}
        >
          {thread.messages.map((message, index) => {
            const previous = thread.messages[index - 1];
            return (
              <CommentMessageView
                canResolve={canComment && index === 0}
                canManage={!resolved}
                editing={editingMessageId === message.id}
                hideAvatar={previous?.user.id === message.user.id}
                key={message.clientId ?? message.id}
                message={message}
                onDelete={() => onDeleteMessage(message.id)}
                onEdit={(body) => onEditMessage(message.id, body)}
                onEditingChange={(editing) => {
                  setEditingMessageId(editing ? message.id : null);
                }}
                onRequestEdit={() => requestEdit(message.id)}
                onResolve={onResolve}
              />
            );
          })}
        </div>
      ) : null}
      {canComment && resolved ? (
        <div className="p-2.5">
          <Button
            className="w-full justify-center"
            onClick={onReopen}
            size="sm"
            variant="outline"
          >
            <Undo2 data-icon="inline-start" />
            Reopen
          </Button>
        </div>
      ) : canComment ? (
        <div className="p-2.5">
          <Composer
            autoFocus={autoFocusComposer}
            avatarUser={user}
            cancelDisabled={sending || !reply.trim() || Boolean(editingMessageId)}
            disabled={!reply.trim()}
            escapeBehavior="clear-or-cancel"
            onChange={setReply}
            onCancel={() => {
              setReply("");
              onClose();
            }}
            onSubmit={async () => {
              setSending(true);
              // Reopening a composer during a slow save can start a newer draft.
              if (await onSubmit(reply) && (!replyBuffer || replyBuffer.current === reply)) setReply("");
              setSending(false);
            }}
            placeholder={composerPlaceholder}
            readOnly={sending || Boolean(editingMessageId)}
            submitLabel={submitLabel}
            value={reply}
          />
        </div>
      ) : null}
    </div>
  );
}
