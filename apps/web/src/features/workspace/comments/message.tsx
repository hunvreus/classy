import { Check, Pen, Trash2 } from "@/components/icons";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { CommentAvatar } from "@/features/workspace/comments/avatar";
import { Composer } from "@/features/workspace/comments/composer";
import {
  commentEdited,
  timeAgo,
  userLabel,
} from "@/features/workspace/comments/utils";
import type { CommentMessage } from "@/lib/workspace/types";

type CommentMessageViewProps = {
  canManage: boolean;
  canResolve: boolean;
  hideAvatar: boolean;
  editing: boolean;
  message: CommentMessage;
  onDelete: () => void;
  onEdit: (body: string) => Promise<boolean>;
  onEditingChange: (editing: boolean) => void;
  onRequestEdit: () => void;
  onResolve: () => void;
};

export function CommentMessageView({
  canManage,
  canResolve,
  hideAvatar,
  editing,
  message,
  onDelete,
  onEdit,
  onEditingChange,
  onRequestEdit,
  onResolve,
}: CommentMessageViewProps) {
  const [saving, setSaving] = useState(false);
  const [body, setBody] = useState(message.body);

  function setEditingState(next: boolean) {
    onEditingChange(next);
  }

  useEffect(() => {
    if (!editing) {
      setBody(message.body);
    }
  }, [editing, message.body]);

  return (
    <div className="flex gap-2">
      {hideAvatar ? (
        <div className="size-7 shrink-0"></div>
      ) : (
        <CommentAvatar user={message.user} />
      )}
      <div className="min-w-0 flex-1">
        <div className="space-y-1">
          <div className="flex h-3 min-w-0 items-center gap-2">
            <div className="flex min-w-0 flex-1 items-baseline gap-1 text-xs text-muted-foreground">
              <span className="truncate font-medium">
                {userLabel(message.user)}
              </span>
              {message.user.kind === "agent" ? (
                <span className="rounded border px-1 text-[10px] leading-3 text-muted-foreground">
                  agent
                </span>
              ) : null}
              <span className="shrink-0">·</span>
              <span className="shrink-0">{timeAgo(message.createdAt)}</span>
              {commentEdited(message) ? (
                <>
                  <span className="shrink-0">·</span>
                  <span className="shrink-0">edited</span>
                </>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center">
              {canResolve && canManage ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      className="shrink-0 text-muted-foreground hover:text-foreground"
                      onClick={onResolve}
                      size="icon-xs"
                      variant="ghost"
                    >
                      <Check />
                      <span className="sr-only">Resolve</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top">Resolve</TooltipContent>
                </Tooltip>
              ) : null}
              {message.canManage && canManage ? (
                <>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        className="shrink-0 text-muted-foreground hover:text-foreground"
                        onClick={onRequestEdit}
                        size="icon-xs"
                        variant="ghost"
                      >
                        <Pen />
                        <span className="sr-only">Edit comment</span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top">Edit</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        className="shrink-0 text-muted-foreground hover:text-destructive"
                        onClick={onDelete}
                        size="icon-xs"
                        variant="ghost"
                      >
                        <Trash2 />
                        <span className="sr-only">Delete comment</span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top">Delete</TooltipContent>
                  </Tooltip>
                </>
              ) : null}
            </div>
          </div>
          {editing ? (
            <Composer
              autoFocus
              className="mt-2"
              disabled={!body.trim() || body.trim() === message.body}
              onChange={setBody}
              onCancel={() => setEditingState(false)}
              cancelDisabled={saving}
              readOnly={saving}
              onSubmit={async () => {
                setSaving(true);
                if (await onEdit(body)) setEditingState(false);
                setSaving(false);
              }}
              placeholder="Edit comment..."
              submitLabel="Save"
              value={body}
            />
          ) : (
            <p className="whitespace-pre-wrap text-sm">{message.body}</p>
          )}
        </div>
      </div>
    </div>
  );
}
