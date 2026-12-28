import type { DragEvent } from "react";
import { workspaceFileType } from "@/lib/workspace/file-types";
import type { EntryTarget, WorkspaceData } from "@/lib/workspace/types";
import {
  TRASH_DROP_TARGET,
  dropDestination,
  canDropIntoTrash,
  type TreeEntry,
  type TreeModel,
} from "./tree";

export type SidebarDrag = {
  dragItem: EntryTarget | null;
  dragTarget: string | null;
  onSetDragTarget: (target: string | null) => void;
  onDragStart: (item: EntryTarget) => void;
  onDragEnd: () => void;
  onDropFolder: (item: EntryTarget, folderId: string | null) => void;
  onDropTrash: (item: EntryTarget) => void;
  onImportFiles: (files: File[], folderId: string | null) => void;
};

type TreeDrag = SidebarDrag & { treeId: string; model: TreeModel; data: WorkspaceData };

export function dragSource(getTree: () => SidebarDrag, item: EntryTarget, draggable: boolean) {
  return {
    draggable,
    onDragEnd: () => getTree().onDragEnd(),
    onDragStart(event: DragEvent) {
      if (item.type === "file") event.dataTransfer.setData(workspaceFileType, item.id);
      getTree().onDragStart(item);
    },
  };
}

function destinationPrefix(treeId: string) {
  return "destination:" + treeId + ":";
}

export function destinationId(treeId: string, folderId: string | null) {
  return destinationPrefix(treeId) + (folderId ?? "root");
}

// Rejected drops must also stop here. A writable ancestor is never a fallback.
function dropHandlers(ctx: SidebarDrag, id: string | null, move?: () => void, copy?: (files: File[]) => void) {
  function effect(event: DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    const transfer = event.dataTransfer;
    if (transfer?.types?.includes("Files") || transfer?.files?.length) return copy ? "copy" : "none";
    return move ? "move" : "none";
  }
  return {
    onDragOver(event: DragEvent) {
      const action = effect(event);
      if (event.dataTransfer) event.dataTransfer.dropEffect = action;
      const target = action === "none" ? null : id;
      if (ctx.dragTarget !== target) ctx.onSetDragTarget(target);
    },
    onDrop(event: DragEvent) {
      const action = effect(event);
      ctx.onSetDragTarget(null);
      if (action === "move") move?.();
      if (action === "copy" && event.dataTransfer.files.length) copy?.(Array.from(event.dataTransfer.files));
    },
  };
}

function leave(ctx: SidebarDrag, prefix: string) {
  return (event: DragEvent) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    if (ctx.dragTarget?.startsWith(prefix)) ctx.onSetDragTarget(null);
  };
}

function destinationHandlers(ctx: TreeDrag, target: TreeEntry | null) {
  const { model, data, dragItem, treeId } = ctx;
  const destination = dropDestination(dragItem, model, data, target);
  if (!destination) return dropHandlers(ctx, null);
  const { folderId, canMove, canImport } = destination;
  return dropHandlers(ctx, destinationId(treeId, folderId),
    dragItem && canMove ? () => ctx.onDropFolder(dragItem, folderId) : undefined,
    canImport ? files => ctx.onImportFiles(files, folderId) : undefined);
}

// Resolve only the row under the pointer, with the current drag and permissions.
export function treeDrop(getTree: () => TreeDrag, target: TreeEntry) {
  return {
    onDragOver: (event: DragEvent) => destinationHandlers(getTree(), target).onDragOver(event),
    onDrop: (event: DragEvent) => destinationHandlers(getTree(), target).onDrop(event),
  };
}

export function sectionDrop(ctx: TreeDrag) {
  return {
    ...(ctx.treeId === "workspace" ? destinationHandlers(ctx, null) : dropHandlers(ctx, null)),
    onDragLeave: leave(ctx, destinationPrefix(ctx.treeId)),
  };
}

export function trashDrop(ctx: SidebarDrag, model: TreeModel) {
  const item = ctx.dragItem;
  const allowed = item && canDropIntoTrash(item, model);
  return {
    active: allowed && ctx.dragTarget === TRASH_DROP_TARGET,
    handlers: {
      ...dropHandlers(ctx, TRASH_DROP_TARGET, allowed ? () => ctx.onDropTrash(item) : undefined),
      onDragLeave: leave(ctx, TRASH_DROP_TARGET),
    },
  };
}
