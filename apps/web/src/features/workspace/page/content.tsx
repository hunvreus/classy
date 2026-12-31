import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from "react";

import { ReadFeedback, type ReadState } from "@/components/read-feedback";
import { HttpError } from "@/lib/http";
import { measurePerf } from "@/lib/perf";
import { queryKeys } from "@/lib/query";
import { buildFolderPath } from "@/lib/workspace/display";
import { loadTrashedFile } from "@/lib/workspace/file-api";
import type { Note, TrashItem, WorkspaceData } from "@/lib/workspace/types";
import { FileInfo } from "../files/file-info";
import { FileViewer } from "../files/file-viewer";
import { RIGHT_SIDEBAR_STORAGE_KEY } from "../state/sidebar-storage";
import { TrashPage, type WorkspaceTrashController } from "../trash";
import { DeletedItemBanner } from "../trash/deleted-item-banner";
import { FolderEmptyState, UnavailableState, WorkspaceEmptyState } from "./content-empty-states";
import { trashItemFromNote } from "./content-model";
import { DocumentLayout, useDetailsPanel } from "./document-layout";
import { workspaceFileHeader } from "./header";
import type { NoteOptions } from "./note-content";
import { NoteContent } from "./note-loader";
import { WorkspaceContentSkeleton, WorkspaceDetailsSidebarSkeleton, WorkspaceHeaderSkeleton } from "./skeleton";

const FileBacklinks = lazy(() => import("../details/details-sidebar").then(m => ({ default: m.FileBacklinks })));

type WorkspaceContentProps = {
  activeNote: Note | null;
  activeNoteId: string | null;
  data: WorkspaceData;
  fileId?: string;
  folderId?: string;
  folderUnavailable: boolean;
  noteUnavailable: boolean;
  noteOptions: NoteOptions;
  noteFailure: ReadState | null;
  routeNoteLoading: boolean;
  trash: WorkspaceTrashController;
  trashView: boolean;
  onCreateNote: () => void;
  onDeletePermanently: (item: TrashItem) => void;
  onRestore: (item: TrashItem) => void;
};

export function WorkspaceContent({
  activeNote, activeNoteId, data, fileId, folderId, folderUnavailable, noteUnavailable,
  noteOptions, noteFailure, routeNoteLoading, trash, trashView, onCreateNote, onDeletePermanently, onRestore,
}: WorkspaceContentProps) {
  const details = useDetailsPanel(RIGHT_SIDEBAR_STORAGE_KEY, !fileId);
  const [noteLayoutRendered, setNoteLayoutRendered] = useState(false);
  const canManage = data.permissions.canManageWorkspace;
  // Retain unsent comments across note changes only within this signed-in workspace.
  const replies = useMemo(() => new Map<string, string>(), [data.workspace.id, noteOptions.user.id]);

  useEffect(() => {
    setNoteLayoutRendered(false);
  }, [data.workspace.id]);

  useEffect(() => {
    if (activeNote && !activeNote.deletedAt && !routeNoteLoading) {
      measurePerf("workspace.note.data-ready", "workspace.note.select", { noteId: activeNote.id });
      setNoteLayoutRendered(true);
    }
  }, [activeNote?.deletedAt, activeNote?.id, routeNoteLoading]);

  function notice(item: TrashItem) {
    return (
      <DeletedItemBanner
        item={item}
        onDeletePermanently={canManage ? () => onDeletePermanently(item) : undefined}
        onRestore={() => onRestore(item)}
      />
    );
  }

  if (trashView) return (
    <TrashPage
      items={trash.items}
      loading={trash.loading}
      read={trash.read}
      onDeletePermanently={canManage ? onDeletePermanently : undefined}
      onRestore={onRestore}
      workspaceHandle={data.workspace.handle}
    />
  );
  if (fileId) return <FileContent fileId={fileId} data={data} details={details} notice={notice} />;
  if (noteFailure) return <ReadFeedback query={noteFailure} />;

  const loading = (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-background">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <WorkspaceHeaderSkeleton />
        <WorkspaceContentSkeleton />
      </section>
      {noteLayoutRendered && details.open ? <WorkspaceDetailsSidebarSkeleton /> : null}
    </div>
  );
  const unavailable = noteUnavailable || folderUnavailable;
  if (routeNoteLoading || (activeNoteId && !activeNote && !unavailable)) return loading;
  if (activeNote && !unavailable) return (
    <Suspense fallback={loading}>
      <NoteContent
        {...noteOptions}
        key={activeNote.id}
        replies={replies}
        note={activeNote}
        data={data}
        details={details}
        notice={activeNote.deletedAt ? notice(trashItemFromNote(activeNote)) : null}
      />
    </Suspense>
  );

  return (
    <DocumentLayout header={{}} preview={false} panel={details}>
      {() => {
        if (unavailable) return <UnavailableState folderUnavailable={folderUnavailable} />;
        if (folderId) return <FolderEmptyState />;
        if (!data.notes.length && !data.folders.length && !data.files.length) {
          return <WorkspaceEmptyState onCreate={data.permissions.canCreateRootEntries ? onCreateNote : undefined} />;
        }
        return (
          <main className="flex min-h-0 flex-1 items-center justify-center">
            <p className="text-sm text-muted-foreground">Create or select a note.</p>
          </main>
        );
      }}
    </DocumentLayout>
  );
}

function FileContent({ fileId, data, details, notice }: {
  fileId: string;
  data: WorkspaceData;
  details: ReturnType<typeof useDetailsPanel>;
  notice: (item: TrashItem) => ReactNode;
}) {
  const file = data.files.find(item => item.id === fileId);
  const trashed = useQuery({
    enabled: !file,
    queryKey: [...queryKeys.trash(data.workspace.id), "file", fileId],
    queryFn: () => loadTrashedFile(data.workspace.id, fileId),
    gcTime: 0,
    retry: false,
  });
  const deleted = !file && !trashed.error ? trashed.data : null;
  const ready = file?.state === "ready" ? file : undefined;
  const entry = ready ?? deleted;
  const header = entry ? workspaceFileHeader({
    file: entry,
    folderPath: ready ? buildFolderPath(ready.parentFolderId, data.folders) : undefined,
    workspaceHandle: data.workspace.handle,
    notice: deleted && notice({
      kind: "file", id: deleted.id, name: deleted.name, path: "", preview: "", deletedAt: deleted.deletedAt ?? "",
    }),
  }) : {};
  const tabs = ready ? {
    details: <FileInfo file={ready} workspace={data.workspace.name} />,
    backlinks: <FileBacklinks file={ready} />,
  } : undefined;
  const missing = trashed.error instanceof HttpError && trashed.error.status === 404;
  return (
    <DocumentLayout header={header} preview panel={details} tabs={tabs}>
      {onScrollChange => !file && (trashed.isPending || (trashed.error && !missing))
        ? <ReadFeedback query={trashed} />
        : <FileViewer file={file ?? deleted ?? undefined} onScrollChange={onScrollChange} />}
    </DocumentLayout>
  );
}
