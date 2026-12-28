import type { WikilinkTarget } from "@/lib/editor/link-format";
import { folderPathLookup, parentPathFromPath } from "@/lib/workspace/display";
import type { Note, ResolvedCommentAnchor, TrashItem, WorkspaceData } from "@/lib/workspace/types";

export function editorStatsLabel(note: Pick<Note, "content"> | null, showEditorStats: boolean) {
  if (!note || !showEditorStats) {
    return null;
  }

  const characters = note.content.length;
  const words = countWords(note.content);
  return `${words} words · ${characters} characters`;
}

export function sameResolvedCommentAnchors(
  first: Array<ResolvedCommentAnchor>,
  second: Array<ResolvedCommentAnchor>,
) {
  if (first.length !== second.length) {
    return false;
  }

  for (let index = 0; index < first.length; index += 1) {
    const left = first[index];
    const right = second[index];
    if (
      left.threadId !== right.threadId ||
      left.from !== right.from ||
      left.to !== right.to ||
      left.text !== right.text
    ) {
      return false;
    }
  }

  return true;
}

export function trashItemFromNote(note: Note): TrashItem {
  return {
    deletedAt: note.deletedAt ?? "",
    id: note.id,
    kind: "note",
    name: note.name,
    path: "",
    preview: "",
  };
}

function countWords(value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return 0;
  }

  return trimmed.split(/\s+/).length;
}

export function workspaceLinkTargets({ notes, folders, files, workspace }: WorkspaceData): WikilinkTarget[] {
  const pathFor = folderPathLookup(folders);
  const targets = notes.map((note): WikilinkTarget => {
    const path = pathFor(note.parentFolderId);
    return {
      id: note.id,
      kind: "note",
      label: note.name,
      path,
      description: path,
      updatedAt: note.updatedAt,
      url: `/${workspace.handle}/notes/${note.id}`,
    };
  });
  for (const file of files) {
    if (file.state !== "ready") continue;
    targets.push({
      contentType: file.mimeType,
      id: file.id,
      kind: "file",
      label: file.name,
      path: file.path,
      description: parentPathFromPath(file.path),
      updatedAt: file.updatedAt,
      url: `/api/workspaces/${file.workspaceId}/files/${file.id}/content`,
    });
  }
  return targets;
}
