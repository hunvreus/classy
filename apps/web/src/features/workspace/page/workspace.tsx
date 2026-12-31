import { desktop } from "@/lib/desktop";
import { Blocks, Code2, FolderPlus, PenLine, Connect, Settings, PencilEdit, Trash2 } from "@/components/icons";
import type { NoteActionHandlers } from "../notes/actions";
import type { ShareTarget } from "../share/share-model";
import { displayedNoteName } from "@/lib/workspace/names";
import { WorkspaceSearch } from "./search";
import { desktopCommands, noteCommands, themeCommands, type SearchCommand } from "../search-commands";
import { WorkspaceShortcuts, ShortcutsDialog, ShortcutsIcon } from "../shortcuts";
import { shortcuts, type Shortcut } from "@/lib/editor/shortcuts";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ErrorPage } from "@/features/app/error-page";
import { NotFoundContent } from "@/features/app/not-found-page";

import { SidebarInset } from "@/components/ui/sidebar";
import { WorkspaceSidebars } from "../sidebars";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NoteExitDialog } from "./note-exit-dialog";
import { useNotePersistence } from "@/features/workspace/editor/use-note-persistence";
import type { NoteFocusRequest } from "@/features/workspace/editor";
import { TrashPageSkeletonBody, useWorkspaceTrash } from "@/features/workspace/trash";
import {
  LEFT_SIDEBAR_DEFAULT_OPEN,
  LEFT_SIDEBAR_STORAGE_KEY,
} from "@/features/workspace/state/sidebar-storage";
import { useWorkspaceSession } from "@/features/workspace/state/use-session";
import { WorkspaceSidebar } from "@/features/workspace/sidebar";
import {
  importDestinationLabel,
  startSidebarUpload,
} from "@/features/workspace/imports/progress";
import { useWorkspaceVisit } from "@/features/workspace/state/use-workspace-visit";
import { filePath, listenForPreviews } from "@/lib/files/viewer";
import { preloadNote } from "./note-loader";
import { WorkspaceContent } from "@/features/workspace/page/content";
import {
  WorkspaceSkeleton,
} from "@/features/workspace/page/skeleton";
import type {
  Folder,
  NoteMetadata,
  TrashItem,
  WorkspaceUser,
} from "@/lib/workspace/types";
import { useWorkspaceActions } from "@/features/workspace/state/use-actions";
import { signOut } from "@/lib/auth/session";
import { noteQuery } from "../state/queries";
import { isOptimisticNoteId, optimisticNoteIdentityKey } from "@/lib/workspace/optimistic";
import { markPerf } from "@/lib/perf";
import { loadStoredBool } from "@/lib/browser-storage";
import { useNoteMode } from "./note-mode";
import { useEditorPreferences } from "@/lib/editor/preferences";

type WorkspaceProps = {
  fileId?: string;
  folderId?: string;
  noteId?: string;
  trashView?: boolean;
  workspaceHandle?: string;
  workspaceId: string;
  user: {
    id: string;
    name?: string | null;
    handle?: string | null;
    email?: string | null;
    image?: string | null;
  };
  onSelectNotePath?: (
    noteId: string | null,
    options?: { replace?: boolean },
  ) => void;
  onSelectWorkspacePath?: (
    path: string,
    options?: { replace?: boolean },
  ) => void;
};

const useIsomorphicLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

const DownloadDialog = lazy(() =>
  import("@/features/workspace/notes/download-dialog").then((module) => ({
    default: module.DownloadDialog,
  })),
);
const MoveDialog = lazy(() =>
  import("@/features/workspace/notes/move-dialog").then((module) => ({
    default: module.MoveDialog,
  })),
);
const ShareDialog = lazy(() =>
  import("@/features/workspace/share/dialog").then((module) => ({
    default: module.ShareDialog,
  })),
);
const WorkspaceDialogs = lazy(() =>
  import("@/features/workspace/page/dialogs").then((module) => ({
    default: module.WorkspaceDialogs,
  })),
);

export function Workspace({
  fileId,
  folderId,
  noteId,
  onSelectNotePath,
  onSelectWorkspacePath,
  trashView = false,
  user,
  workspaceHandle,
  workspaceId: resolvedWorkspaceId,
}: WorkspaceProps) {
  const {
    preferences,
    setTheme,
    setWorkspaceSidebarPreferences,
  } = useEditorPreferences();
  const queryClient = useQueryClient();
  const {
    activeNoteId,
    activeFolderId,
    data,
    error,
    retry,
    expandedFolders,
    folderUnavailable,
    loading,
    noteUnavailable,
    routeNoteLoading,
    noteFailure,
    routeNote,
    setData,
    setExpandedFolders,
    setRouteNote,
    createAndSwitchWorkspace,
    selectNote,
  } = useWorkspaceSession({
    folderId,
    noteId,
    onSelectNotePath,
    onSelectWorkspacePath,
    suppressAutoNoteRedirect: trashView || Boolean(fileId),
    workspaceHandle,
    workspaceId: resolvedWorkspaceId,
  });
  // Start fetching the editor while the note and workspace queries are in flight.
  const openingNote = !fileId && !trashView && Boolean(noteId || activeNoteId);
  useEffect(() => {
    if (openingNote) preloadNote();
  }, [openingNote]);

  const [shareTarget, setShareTarget] = useState<ShareTarget | null>(null);
  const [permanentDeleteTarget, setPermanentDeleteTarget] = useState<TrashItem | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(LEFT_SIDEBAR_DEFAULT_OPEN);
  const [editorFocusRequest, setEditorFocusRequest] = useState<NoteFocusRequest | null>(null);
  // A note remounts on every visit. Cancel a pending focus request when
  // leaving that note or when the user has chosen another control.
  useLayoutEffect(() => {
    if (!editorFocusRequest || editorFocusRequest.noteId !== noteId) return;
    const { dismiss } = editorFocusRequest;
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
      dismiss();
    };
  }, [editorFocusRequest, noteId]);
  const changeNote = useNotePersistence(queryClient, data?.workspace.id);
  const actions = useWorkspaceActions({
    activeNoteId,
    data,
    expandedFolders,
    onSelectNotePath,
    routeNote,
    setData,
    setExpandedFolders,
    onCreatedNoteReady: (noteId) => {
      markPerf("workspace.note.create.focus-request", { noteId });
      setEditorFocusRequest({
        noteId,
        dismiss: () => setEditorFocusRequest(current => current?.noteId === noteId ? null : current),
      });
    },
  });

  const activeMetadataNote = useMemo(
    () => activeNoteId ? data?.notes.find((note) => note.id === activeNoteId) ?? null : null,
    [data?.notes, activeNoteId],
  );
  const activeFolder = activeFolderId
    ? data?.folders.find((folder) => folder.id === activeFolderId) ?? null
    : null;
  const activeNote = noteUnavailable
    ? null
    : activeNoteId && routeNote?.id === activeNoteId
      ? routeNote
      : null;
  const mode = useNoteMode(user.id, fileId || trashView || activeNote?.deletedAt ? undefined : activeNote?.id, preferences.previews);
  const activeNoteForIdentity = activeNote ?? routeNote ?? activeMetadataNote;
  const activeNoteKey = activeNoteForIdentity
    ? optimisticNoteIdentityKey(activeNoteForIdentity)
    : null;
  const sidebarActiveNoteId = noteId ?? activeNoteId;
  const quickCreateParentFolderId =
    activeNote?.parentFolderId ??
    activeMetadataNote?.parentFolderId ??
    activeFolder?.parentFolderId ??
    null;
  const toolbarFolderParentId =
    preferences.newFolderLocation === "root" ? null : quickCreateParentFolderId;
  const toolbarNoteParentId =
    preferences.newNoteLocation === "root" ? null : quickCreateParentFolderId;
  const workspaceId = data?.workspace.id ?? null;
  useWorkspaceVisit({
    enabled: !trashView && !fileId && (!noteId || (!isOptimisticNoteId(noteId) && activeNote?.id === noteId && !activeNote.deletedAt)),
    folderId,
    noteId,
    workspaceId,
  });
  const trash = useWorkspaceTrash({
    enabled: trashView,
    onFileDeleted: (id) => {
      if (id === fileId && data) onSelectWorkspacePath?.(`/${data.workspace.handle}/trash`, { replace: true });
    },
    fallbackNoteId: data?.notes[0]?.id ?? null,
    onSelectNotePath,
    routeNoteId: routeNote?.id ?? noteId ?? null,
    setRouteNote,
    workspaceId,
  });
  const prefetchNote = (prefetchNoteId: string) => {
    if (!workspaceId || isOptimisticNoteId(prefetchNoteId)) return;

    preloadNote();
    void queryClient.prefetchQuery(noteQuery(workspaceId, prefetchNoteId));
  };
  const currentUser: WorkspaceUser = {
    id: user.id,
    name: user.name?.trim() || null,
    handle: user.handle?.trim() || null,
    email: user.email?.trim() || null,
    image: user.image?.trim() || null,
  };
  const handle = data?.workspace.handle;
  useEffect(() => {
    if (!handle || !onSelectWorkspacePath) return;
    return listenForPreviews(handle, onSelectWorkspacePath);
  }, [handle, onSelectWorkspacePath]);

  useIsomorphicLayoutEffect(() => {
    setLeftSidebarOpen(loadStoredBool(LEFT_SIDEBAR_STORAGE_KEY, LEFT_SIDEBAR_DEFAULT_OPEN));
  }, []);

  if (loading) {
    return (
      <WorkspaceSkeleton
        content={trashView ? <TrashPageSkeletonBody /> : undefined}
        leftSidebarOpen={leftSidebarOpen}
      />
    );
  }

  if (!data) {
    return error ? <ErrorPage error={error} reset={retry} /> : <NotFoundContent />;
  }

  function share(resourceType: ShareTarget["resourceType"], row: NoteMetadata | Folder) {
    setShareTarget({ resourceType, resourceId: row.id, workspaceId: row.workspaceId, label: row.name });
  }

  const canExport = Boolean(data.permissions.membershipRole);
  const noteActions: NoteActionHandlers = {
    onCopyMarkdown: actions.copyNoteMarkdown,
    onCopyUrl: actions.copyNoteUrl,
    onDelete: actions.removeNote,
    onDownload: canExport ? actions.openDownloadDialogForNote : undefined,
    onDuplicate: actions.copyNote,
    onLock: actions.toggleNoteLock,
    onMove: actions.openMoveDialogForNote,
    onShare: (note) => share("note", note),
    onToggleFavorite: actions.toggleNoteFavorite,
  };

  const canCreate = (id: string | null) =>
    id
      ? data?.folders.find((folder) => folder.id === id)?.permissions.canCreateChildren
      : data?.permissions.canCreateRootEntries;
  const newNote = canCreate(toolbarNoteParentId) ? () => void actions.addNote(toolbarNoteParentId) : undefined;

  function palette() {
    const commands: SearchCommand[] = [];
    const add = (icon: SearchCommand["icon"], label: string, run: () => void, shortcut?: Shortcut) =>
      commands.push({ icon, label, run, shortcut });
    add(ShortcutsIcon, shortcuts.help.label, () => setShortcutsOpen(true), "help");
    if (newNote) add(PencilEdit, shortcuts.newNote.label, newNote, desktop()?.classyLocal ? "newNote" : undefined);
    if (canCreate(toolbarFolderParentId)) add(FolderPlus, "New folder", () => actions.addFolder(toolbarFolderParentId));
    const openLocal = desktop()?.classyLocal;
    if (openLocal) commands.push(...desktopCommands(openLocal, () => onSelectWorkspacePath?.("/settings/preferences")));
    const note = activeMetadataNote;
    if (note && !isOptimisticNoteId(note.id) && !trashView && !fileId && !note.deletedAt) {
      commands.push(...noteCommands(note, noteActions));
    }
    if (activeNote && !activeNote.deletedAt && !fileId && !trashView) {
      add(mode.previews.markdown ? Code2 : PenLine, mode.previews.markdown ? "Switch to Markdown editor" : "Switch to Visual editor", () => mode.select(!mode.previews.markdown), "mode");
    }
    commands.push(...themeCommands(setTheme));
    if (onSelectWorkspacePath && data) {
      const path = "/" + data.workspace.handle + "/trash";
      if (data.permissions.membershipRole) add(Trash2, "Open trash", () => onSelectWorkspacePath(path));
      add(Settings, "Settings", () => onSelectWorkspacePath("/settings"));
      add(Blocks, "Switch workspace", () => onSelectWorkspacePath("/settings/workspaces"));
      add(Connect, "Connections", () => onSelectWorkspacePath("/settings/connections"));
    }
    return commands;
  }

  return (
    <TooltipProvider>
      <NoteExitDialog />
      {permanentDeleteTarget ? (
        <Suspense fallback={null}>
          <WorkspaceDialogs
            onClosePermanentDelete={() => setPermanentDeleteTarget(null)}
            onDeletePermanently={(target) => void trash.permanentlyDelete(target)}
            permanentDeleteTarget={permanentDeleteTarget}
          />
        </Suspense>
      ) : null}
      {actions.downloadTarget ? (
        <Suspense fallback={null}>
          <DownloadDialog
            onOpenChange={(open) => {
              if (!open) {
                actions.closeDownloadDialog();
              }
            }}
            onSubmit={(input) => void actions.submitDownload(input)}
            open
            target={actions.downloadTarget}
          />
        </Suspense>
      ) : null}
      <WorkspaceSidebars defaultOpen={LEFT_SIDEBAR_DEFAULT_OPEN} storageKey={LEFT_SIDEBAR_STORAGE_KEY}>
        <WorkspaceShortcuts onNewNote={desktop()?.classyLocal ? newNote : undefined} onHelp={() => setShortcutsOpen(true)} onSearch={() => setSearchOpen(true)} />
        {shortcutsOpen && <ShortcutsDialog onOpenChange={setShortcutsOpen} />}
        <WorkspaceSidebar
          onOpenShortcuts={() => setShortcutsOpen(true)}
          activeFileId={fileId}
          folderRename={actions.folderRename}
          fileRename={actions.fileRename}
          onSelectFile={(id) => onSelectWorkspacePath?.(filePath(data.workspace.handle, id))}
          activeFolderId={trashView || fileId ? null : activeFolderId}
          activeNoteName={activeNote && activeNote.id === sidebarActiveNoteId ? displayedNoteName(activeNote) : undefined}
          activeNoteKey={trashView || fileId ? null : activeNoteKey}
          activeNoteId={trashView || fileId ? null : sidebarActiveNoteId}
          activeTrash={trashView}
          activeWorkspaceId={data.workspace.id}
          currentUser={currentUser}
          data={data}
          dragItem={actions.dragItem}
          dragTarget={actions.dragTarget}
          expandedFolders={expandedFolders}
          onCreateFolder={(parentFolderId, treeId) =>
            void actions.addFolder(parentFolderId ?? toolbarFolderParentId, treeId)
          }
          onCreateNote={(parentFolderId) =>
            void actions.addNote(parentFolderId ?? toolbarNoteParentId)
          }
          noteActions={noteActions}
          onDeleteFolder={actions.removeFolder}
          onDeleteFile={actions.removeFile}
          onDragEnd={actions.clearDrag}
          onDragStart={actions.setDragItem}
          onImportFiles={(files, destinationFolderId) => {
            void startSidebarUpload({
              destinationFolderId,
              destinationLabel: importDestinationLabel(data.folders, destinationFolderId),
              files,
              queryClient,
              workspaceId: data.workspace.id,
            });
          }}
          onDropFolder={(item, parentFolderId) =>
            void actions.dropItem(item, parentFolderId)
          }
          onDropTrash={(item) => void actions.dropItemToTrash(item)}
          onDownloadFolder={canExport ? actions.openDownloadDialogForFolder : undefined}
          onDownloadWorkspace={actions.openDownloadDialogForWorkspace}
          onMoveFile={actions.openMoveDialogForFile}
          onMoveFolder={actions.openMoveDialogForFolder}
          onShareFolder={(folder) => share("folder", folder)}
          onToggleFileFavorite={actions.toggleFileFavorite}
          onToggleFolderFavorite={actions.toggleFolderFavorite}
          onPrefetchNote={prefetchNote}
          onSelectNote={(id) => selectNote(id)}
          onSetDragTarget={actions.setDragTarget}
          onSetWorkspaceSidebarPreferences={setWorkspaceSidebarPreferences}
          onCreateWorkspace={createAndSwitchWorkspace}
          onOpenSearch={() => setSearchOpen(true)}
          onSignOut={() => signOut("/login")}
          onToggleFolder={(folderId) =>
            setExpandedFolders((current) => ({
              ...current,
              [folderId]: !(current[folderId] ?? false),
            }))
          }
          preferences={preferences}
        />
        <SidebarInset className="flex h-svh min-h-0 min-w-0 flex-col overflow-hidden">
          <WorkspaceContent
            fileId={fileId}
            activeNote={fileId ? null : activeNote}
            activeNoteId={fileId ? null : activeNoteId}
            data={data}
            folderId={folderId}
            folderUnavailable={folderUnavailable}
            noteUnavailable={noteUnavailable}
            onCreateNote={() => void actions.addNote(null)}
            onDeletePermanently={setPermanentDeleteTarget}
            onRestore={(item) => void trash.restore(item)}
            noteOptions={{
              focusRequest: editorFocusRequest,
              mode,
              onChangeNote: changeNote,
              preferences,
              user: currentUser,
              actions: noteActions,
            }}
            noteFailure={fileId ? null : noteFailure}
            routeNoteLoading={!fileId && routeNoteLoading}
            trash={trash}
            trashView={trashView}
          />
        </SidebarInset>
        {searchOpen ? (
          <WorkspaceSearch
            commands={palette()}
            folders={data.folders}
            notes={data.notes}
            onOpenChange={setSearchOpen}
            onSelectFolder={(folderId) => {
              onSelectWorkspacePath?.(`/${data.workspace.handle}/folders/${folderId}`);
            }}
            onSelectNote={(id) => selectNote(id)}
            open={searchOpen}
            workspaceHandle={data.workspace.handle}
            workspaceId={data.workspace.id}
          />
        ) : null}
      </WorkspaceSidebars>
      {actions.moveTarget ? (
        <Suspense fallback={null}>
          <MoveDialog
            data={data}
            moving={actions.moving}
            onChangeDestination={actions.setMoveParentFolderId}
            onClose={actions.closeMoveDialog}
            onSubmit={() => void actions.submitMoveDialog()}
            open
            target={actions.moveTarget}
            value={actions.moveParentFolderId}
          />
        </Suspense>
      ) : null}
      {shareTarget ? (
        <Suspense fallback={null}>
          <ShareDialog
            onOpenChange={(open) => {
              if (!open) {
                setShareTarget(null);
              }
            }}
            open
            target={shareTarget}
          />
        </Suspense>
      ) : null}
    </TooltipProvider>
  );
}
