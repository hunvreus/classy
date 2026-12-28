import { describe, expect, it } from "vitest";

import { upsertNoteReplacingOptimistic } from "@/features/workspace/state/tree-state";
import { OPTIMISTIC_NOTE_ID_PREFIX } from "@/lib/workspace/optimistic";

describe("workspace tree state", () => {
  it("replaces a matching optimistic note when the real note arrives", () => {
    const optimisticNote = note({
      id: `${OPTIMISTIC_NOTE_ID_PREFIX}new`,
      name: "Untitled",
      parentFolderId: "folder_1",
    });
    const realNote = note({
      id: "note_real",
      name: "Untitled",
      parentFolderId: "folder_1",
    });

    expect(upsertNoteReplacingOptimistic([optimisticNote], realNote)).toEqual([
      realNote,
    ]);
  });

  it("keeps optimistic notes with a different visible identity", () => {
    const optimisticNote = note({
      id: `${OPTIMISTIC_NOTE_ID_PREFIX}new`,
      name: "Untitled",
      parentFolderId: "folder_1",
    });
    const realNote = note({
      id: "note_real",
      name: "Untitled",
      parentFolderId: null,
    });

    expect(upsertNoteReplacingOptimistic([optimisticNote], realNote)).toEqual([
      optimisticNote,
      realNote,
    ]);
  });
});

function note(overrides: {
  id: string;
  name: string;
  parentFolderId: string | null;
}) {
  return {
    favorite: false,
    id: overrides.id,
    locked: false,
    name: overrides.name,
    parentFolderId: overrides.parentFolderId,
  };
}
