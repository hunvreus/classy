import { useState, type ReactElement, type RefObject } from "react";
import type { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import { canEdit } from "@/lib/editor/helpers";
import { allowed, tableEdit, type TableAction } from "@/lib/editor/table-commands";
import { pointedCell, selectAxis } from "@/lib/editor/table-selection";
import type { TablePosition } from "@/lib/editor/tables";

export function TableMenu({
  editor,
  children,
  enabled,
}: {
  editor: RefObject<EditorView | null>;
  children: ReactElement;
  enabled: boolean;
}) {
  const [menu, setMenu] = useState<{
    target: TablePosition;
    snapshot: Text;
  } | null>(null);
  // A peer may have changed the table while the menu was open.
  const { target, snapshot } = menu ?? {};
  function actions(...items: TableAction[]) {
    if (!target) return null;
    return items.map((action) => (
      <ContextMenuItem
        key={action}
        disabled={!allowed(target, action)}
        variant={action.startsWith("Delete") ? "destructive" : "default"}
        onSelect={() => {
          const view = editor.current;
          if (!view || view.state.doc !== snapshot || !canEdit(view.state)) return;
          const spec = tableEdit(view.state, target, action);
          if (spec) view.dispatch(spec);
        }}
      >
        {action}
      </ContextMenuItem>
    ));
  }
  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (!open) setMenu(null);
      }}
    >
      <ContextMenuTrigger
        asChild
        disabled={!enabled}
        className="select-text"
        onContextMenuCapture={(event) => {
          if (!enabled) return;
          const view = editor.current;
          // Moving the caret on right-click can replace the cell span before
          // contextmenu fires, leaving the row as the event target.
          const target = view && (pointedCell(view, event.target) ??
            pointedCell(view, view.dom.ownerDocument.elementFromPoint(event.clientX, event.clientY)));
          if (!view || !target || !canEdit(view.state)) {
            event.stopPropagation();
            return;
          }
          setMenu({ target, snapshot: view.state.doc });
        }}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        className="data-closed:animate-none"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          editor.current?.focus();
        }}
      >
        {target &&
          (["row", "column"] as const).map((axis) => (
            <ContextMenuItem
              key={axis}
              onSelect={() => {
                const view = editor.current;
                if (!view || view.state.doc !== snapshot) return;
                view.dispatch({ selection: selectAxis(target, axis) });
              }}
            >
              Select {axis}
            </ContextMenuItem>
          ))}
        <ContextMenuSeparator />
        {actions(
          "Insert row above",
          "Insert row below",
          "Insert column left",
          "Insert column right",
        )}
        <ContextMenuSeparator />
        <ContextMenuSub>
          <ContextMenuSubTrigger>Move</ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {actions(
              "Move row up",
              "Move row down",
              "Move column left",
              "Move column right",
            )}
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSub>
          <ContextMenuSubTrigger>Align column</ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {actions("Align left", "Align center", "Align right")}
          </ContextMenuSubContent>
        </ContextMenuSub>
        {actions("Sort ascending", "Sort descending")}
        <ContextMenuSeparator />
        {actions("Delete row", "Delete column")}
        <ContextMenuSeparator />
        {actions("Delete table")}
      </ContextMenuContent>
    </ContextMenu>
  );
}
