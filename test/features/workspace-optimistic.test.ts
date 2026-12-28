import { describe, expect, it } from "vitest";

import {
  patchWorkspaceFile,
  patchWorkspaceFolder,
  patchWorkspaceNote,
} from "@/features/workspace/state/optimistic";

describe("workspace optimistic state helpers", () => {
  it("patches only the matching note", () => {
    const workspace = {
      files: [],
      folders: [],
      notes: [
        { id: "note_1", favorite: false, name: "One" },
        { id: "note_2", favorite: false, name: "Two" },
      ],
    };

    expect(patchWorkspaceNote(workspace, "note_2", { favorite: true })).toEqual({
      files: [],
      folders: [],
      notes: [
        { id: "note_1", favorite: false, name: "One" },
        { id: "note_2", favorite: true, name: "Two" },
      ],
    });
  });

  it("patches only the matching folder", () => {
    const workspace: {
      files: Array<{ id: string }>;
      folders: Array<{ id: string; parentFolderId: string | null }>;
      notes: Array<{ id: string }>;
    } = {
      files: [],
      folders: [
        { id: "folder_1", parentFolderId: null },
        { id: "folder_2", parentFolderId: null },
      ],
      notes: [],
    };

    expect(patchWorkspaceFolder(workspace, "folder_1", { parentFolderId: "folder_2" })).toEqual({
      files: [],
      folders: [
        { id: "folder_1", parentFolderId: "folder_2" },
        { id: "folder_2", parentFolderId: null },
      ],
      notes: [],
    });
  });

  it("patches only the matching file", () => {
    const workspace = {
      files: [
        { id: "file_1", name: "one.png" },
        { id: "file_2", name: "two.png" },
      ],
      folders: [],
      notes: [],
    };

    expect(patchWorkspaceFile(workspace, "file_1", { name: "renamed.png" })).toEqual({
      files: [
        { id: "file_1", name: "renamed.png" },
        { id: "file_2", name: "two.png" },
      ],
      folders: [],
      notes: [],
    });
  });
});
