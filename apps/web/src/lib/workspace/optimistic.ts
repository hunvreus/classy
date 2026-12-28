export const OPTIMISTIC_NOTE_ID_PREFIX = "optimistic-note-";

export function isOptimisticNoteId(noteId: string) {
  return noteId.startsWith(OPTIMISTIC_NOTE_ID_PREFIX);
}

export function optimisticNoteIdentityKey(note: { name: string; parentFolderId: string | null }) {
  return `${note.parentFolderId ?? "root"}:${note.name}`;
}
