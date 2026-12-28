type PatchableWorkspaceEntries = {
  files: Array<{ id: string }>;
  folders: Array<{ id: string }>;
  notes: Array<{ id: string }>;
};

export function patchWorkspaceNote<T extends PatchableWorkspaceEntries>(
  workspace: T,
  noteId: string,
  patch: Partial<T["notes"][number]>,
): T {
  return {
    ...workspace,
    notes: workspace.notes.map((candidate) =>
      candidate.id === noteId ? { ...candidate, ...patch } : candidate,
    ),
  };
}

export function patchWorkspaceFolder<T extends PatchableWorkspaceEntries>(
  workspace: T,
  folderId: string,
  patch: Partial<T["folders"][number]>,
): T {
  return {
    ...workspace,
    folders: workspace.folders.map((candidate) =>
      candidate.id === folderId ? { ...candidate, ...patch } : candidate,
    ),
  };
}

export function patchWorkspaceFile<T extends PatchableWorkspaceEntries>(
  workspace: T,
  fileId: string,
  patch: Partial<T["files"][number]>,
): T {
  return {
    ...workspace,
    files: workspace.files.map((candidate) =>
      candidate.id === fileId ? { ...candidate, ...patch } : candidate,
    ),
  };
}
