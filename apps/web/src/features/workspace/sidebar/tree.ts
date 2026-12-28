import type {
  EntryTarget,
  FileAsset,
  Folder,
  NoteMetadata,
  WorkspaceData,
} from "@/lib/workspace/types";
import type { SidebarSort } from "@/lib/user/config";

export const TRASH_DROP_TARGET = "__trash__";

export type TreeEntry = EntryTarget;

export type TreeModel = {
  folders: Map<string, Folder>;
  files: Map<string, FileAsset>;
  notes: Map<string, NoteMetadata>;
  children: Map<string | null, Array<TreeEntry>>;
  favorites: TreeEntry[];
};

export function buildTreeModel(data: WorkspaceData): TreeModel {
  const folders = new Map(data.folders.map((folder) => [folder.id, folder]));
  const files = new Map(data.files.map((file) => [file.id, file]));
  const notes = new Map(data.notes.map((note) => [note.id, note]));
  const children = new Map<string | null, Array<TreeEntry>>();
  const favorites: TreeEntry[] = [];
  function add(type: TreeEntry["type"], entry: Folder | NoteMetadata | FileAsset) {
    const item = { type, id: entry.id };
    const siblings = children.get(entry.parentFolderId);
    if (siblings) siblings.push(item);
    else children.set(entry.parentFolderId, [item]);
    if (entry.favorite) favorites.push(item);
  }
  for (const folder of folders.values()) add("folder", folder);
  for (const note of notes.values()) add("note", note);
  for (const file of files.values()) {
    if (file.state === "ready") add("file", file);
  }
  return { children, favorites, files, folders, notes };
}

function resource(item: TreeEntry, model: TreeModel) {
  if (item.type === "file") return model.files.get(item.id);
  if (item.type === "note") return model.notes.get(item.id);
  return model.folders.get(item.id);
}

const byName = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function sortTreeEntries(entries: TreeEntry[], model: TreeModel, sort: SidebarSort) {
  return [...entries].sort((left, right) => {
    const a = resource(left, model);
    const b = resource(right, model);
    if (!a || !b) return 0;
    if (sort !== "name") {
      const field = sort === "updated" ? "updatedAt" : "createdAt";
      const date = b[field].localeCompare(a[field]);
      if (date) return date;
    }
    return byName.compare(a.name, b.name) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });
}

export function canDropIntoFolder(
  item: EntryTarget | null,
  model: TreeModel,
  folderId: string,
) {
  if (!item || !model.folders.get(folderId)?.permissions.canCreateChildren) return false;
  const source = resource(item, model);
  if (!source?.permissions.canMove || source.parentFolderId === folderId) return false;
  if (item.type !== "folder") return true;

  // Check only this destination's ancestry, bounded even for cyclic imports.
  let parent: string | null = folderId;
  for (let count = 0; parent !== null; count++) {
    if (parent === item.id || count >= model.folders.size) return false;
    const ancestor = model.folders.get(parent);
    if (!ancestor) return false;
    parent = ancestor.parentFolderId;
  }
  return true;
}

export function canDropIntoRoot(
  item: EntryTarget | null,
  model: TreeModel,
  data: WorkspaceData,
) {
  const source = item && resource(item, model);
  return Boolean(source?.permissions.canMove && data.permissions.canCreateRootEntries && source.parentFolderId !== null);
}

// null is the workspace root. A missing destination must never resolve to root.
export function dropDestination(
  item: EntryTarget | null,
  model: TreeModel,
  data: WorkspaceData,
  target: TreeEntry | null,
) {
  const folderId = !target ? null : target.type === "folder" ? target.id : resource(target, model)?.parentFolderId;
  if (folderId === undefined) return;
  const canMove = folderId === null
    ? canDropIntoRoot(item, model, data)
    : canDropIntoFolder(item, model, folderId);
  const canCreate = folderId === null
    ? data.permissions.canCreateRootEntries
    : model.folders.get(folderId)?.permissions.canCreateChildren;
  return { folderId, canMove, canImport: Boolean(data.permissions.membershipRole && canCreate) };
}

export function canDropIntoTrash(item: EntryTarget | null, model: TreeModel) {
  return Boolean(item && resource(item, model)?.permissions.canDelete);
}
