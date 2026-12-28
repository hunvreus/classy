import { useCallback, useEffect, useRef, type ComponentProps, type ReactNode } from "react";

import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Chevron, rowClass } from "./resource-row";

type RenameRowProps = {
  id: string;
  treeId: string;
  nested: boolean;
  value: string;
  error?: string | null;
  onChange: (value: string) => void;
  onCancel: () => void;
  onSubmit: () => Promise<boolean>;
} & (
  | { kind: "folder"; open: boolean }
  | { kind: "file"; icon: ReactNode; extension: string }
);

export function RenameRow(props: RenameRowProps) {
  const { id, treeId, nested, value, error, onChange, onCancel, onSubmit } = props;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const outsidePointerDownRef = useRef<() => void>(() => undefined);

  const focus = useCallback(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, []);
  const submit = useCallback(async () => {
    if (await onSubmit()) return;
    window.requestAnimationFrame(focus);
  }, [focus, onSubmit]);

  outsidePointerDownRef.current = error ? onCancel : () => void submit();

  useEffect(() => {
    const frame = window.requestAnimationFrame(focus);
    return () => window.cancelAnimationFrame(frame);
  }, [focus, id]);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      if (!rowRef.current?.contains(event.target as Node | null)) {
        outsidePointerDownRef.current();
      }
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, []);

  const input = {
    ref: inputRef,
    "aria-label": props.kind === "folder" ? "Folder name" : "File name",
    "aria-invalid": Boolean(error),
    value,
    onChange: (event) => onChange(event.target.value),
    onClick: (event) => event.stopPropagation(),
    onPointerDown: (event) => event.stopPropagation(),
    onFocus: (event) => event.currentTarget.select(),
    onKeyDown: (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void submit();
      } else if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      }
    },
  } satisfies ComponentProps<"input">;

  return (
    <div
      className={cn(rowClass(nested), "text-subtle-foreground")}
      data-sidebar-folder-id={props.kind === "folder" ? id : undefined}
      data-sidebar-file-id={props.kind === "file" ? id : undefined}
      data-sidebar-tree-id={treeId}
      ref={rowRef}
    >
      {props.kind === "folder" && <Chevron open={props.open} />}
      <div className="min-w-0 flex-1">
        <Tooltip open={Boolean(error)}>
          <TooltipTrigger asChild>
            <span className="block min-w-0">
              {props.kind === "folder" ? (
                <Input {...input} className="h-6 w-full text-foreground" />
              ) : (
                <InputGroup className="h-6 rounded-md">
                  <InputGroupAddon align="inline-start" className="shrink-0 pl-2 text-muted-foreground">
                    {props.icon}
                  </InputGroupAddon>
                  <InputGroupInput {...input} className="h-6 px-2 text-foreground" />
                  {props.extension && (
                    <InputGroupAddon align="inline-end" className="shrink-0 pr-2 text-sm font-normal text-muted-foreground">
                      {props.extension}
                    </InputGroupAddon>
                  )}
                </InputGroup>
              )}
            </span>
          </TooltipTrigger>
          {error && <TooltipContent align="start" side="bottom" sideOffset={6}>{error}</TooltipContent>}
        </Tooltip>
      </div>
    </div>
  );
}
