import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { CommentAvatar } from "@/features/workspace/comments/avatar";
import type { WorkspaceUser } from "@/lib/workspace/types";
import { cn } from "@/lib/utils";

type ComposerProps = {
  avatarSpacer?: boolean;
  avatarUser?: WorkspaceUser;
  autoFocus?: boolean;
  className?: string;
  disabled: boolean;
  cancelDisabled?: boolean;
  escapeBehavior?: "cancel-with-value" | "clear-or-cancel";
  placeholder: string;
  submitLabel: string;
  value: string;
  readOnly?: boolean;
  onChange: (value: string) => void;
  onCancel: () => void;
  onFocus?: () => void;
  onSubmit: () => void;
};

export function Composer({
  avatarSpacer,
  avatarUser,
  autoFocus,
  className,
  disabled,
  cancelDisabled = false,
  escapeBehavior = "cancel-with-value",
  placeholder,
  submitLabel,
  value,
  readOnly,
  onChange,
  onCancel,
  onFocus,
  onSubmit,
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!autoFocus) {
      return;
    }

    const timeout = window.setTimeout(() => {
      window.requestAnimationFrame(() => {
        const textarea = textareaRef.current;
        if (!textarea) {
          return;
        }

        textarea.focus({ preventScroll: true });
        textarea.setSelectionRange(
          textarea.value.length,
          textarea.value.length,
        );
      });
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [autoFocus]);

  return (
    <div
      className={cn("flex items-start gap-2", className)}
      onClick={(event) => event.stopPropagation()}
    >
      {avatarUser ? (
        <CommentAvatar className="mt-0.5" user={avatarUser} />
      ) : avatarSpacer ? (
        <div className="size-7 shrink-0" />
      ) : null}
      <div className="min-w-0 flex-1 space-y-2">
        <Textarea
          className="min-h-8 resize-none px-2.5 py-[5px]"
          disabled={readOnly}
          ref={textareaRef}
          onChange={(event) => onChange(event.target.value)}
          onFocus={onFocus}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              if (escapeBehavior === "clear-or-cancel") {
                if (value.trim()) {
                  onChange("");
                } else {
                  onCancel();
                }
              } else if (value.trim()) {
                onCancel();
              }
              return;
            }

            if (event.key !== "Enter" || event.shiftKey) {
              return;
            }

            event.preventDefault();
            if (!disabled && !readOnly) {
              onSubmit();
            }
          }}
          placeholder={placeholder}
          value={value}
        />
        <div className="flex justify-end gap-1.5">
          <Button
            disabled={cancelDisabled}
            onClick={onCancel}
            size="sm"
            variant="ghost"
          >
            Cancel
          </Button>
          <Button disabled={disabled || readOnly} onClick={onSubmit} size="sm">
            {submitLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
