import { memo, useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { FileText } from "@/components/icons";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  SidebarGroup, SidebarGroupContent, SidebarMenu, SidebarMenuButton, SidebarMenuItem,
  SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, useSidebar,
} from "@/components/ui/sidebar";
import { NoteActions, type NoteActionHandlers } from "@/features/workspace/notes/actions";
import { defaultWorkspaceSidebarPreferences, type SidebarSection, type SidebarSort, type WorkspaceSidebarPreferences } from "@/lib/user/config";
import { cn } from "@/lib/utils";
import { WorkspaceEntryIcon } from "@/lib/workspace/file-icons";
import { isOptimisticNoteId, optimisticNoteIdentityKey } from "@/lib/workspace/optimistic";
import type { FileAsset, Folder as FolderType, NoteMetadata } from "@/lib/workspace/types";
import { destinationId, dragSource, sectionDrop, treeDrop, type SidebarDrag } from "./drag";
import { RenameRow } from "./rename";
import { Chevron, Label, ResourceActionsMenu, ResourceRow } from "./resource-row";
import type { SectionOrder } from "./section";
import { sortTreeEntries, type TreeEntry, type TreeModel } from "./tree";
import { FileActions, FolderActions, WorkspaceSectionMenu, type TreeMenuOptions } from "./tree-menus";

export type TreeOptions = SidebarDrag & TreeMenuOptions & {
  activeWorkspaceId: string;
  onDownloadWorkspace: () => void;
  onSetWorkspaceSidebarPreferences: (workspaceId: string, patch: Partial<WorkspaceSidebarPreferences>) => void;
  activeFileId?: string;
  activeFolderId: string | null;
  activeNoteName?: string;
  activeNoteKey: string | null;
  activeNoteId: string | null;
  noteActions: NoteActionHandlers;
  onPrefetchNote?: (noteId: string) => void;
  onSelectFile: (fileId: string) => void;
  onSelectNote: (noteId: string) => void;
};

type TreeProps = TreeOptions & {
  model: TreeModel;
  treeId: SidebarSection;
  entryLimit?: number;
  footer?: ReactNode;
  order: SectionOrder;
  sidebarPreferences: WorkspaceSidebarPreferences;
};

type TreeRowsProps = Pick<TreeProps,
  "model" | "treeId" | "activeNoteId" | "activeNoteName" | "activeNoteKey" | "activeFolderId" |
  "activeFileId" | "expandedFolders" | "dragTarget" | "entryLimit" | "noteActions"
> & {
  getTree: () => TreeProps;
  sort: SidebarSort;
  folders: FolderType[];
  canManageWorkspace: boolean;
  canDownloadFolder: boolean;
  folderRename: TreeProps["folderRename"] | null;
  fileRename: TreeProps["fileRename"] | null;
  path?: string[];
};

type RowProps = Pick<TreeRowsProps, "getTree" | "treeId"> & { nested: boolean; active: boolean };

export function WorkspaceTree(props: TreeProps) {
  const { model, treeId } = props;
  const sort = props.sidebarPreferences.sections[treeId]?.sort ?? defaultWorkspaceSidebarPreferences.sections[treeId].sort;
  // Only presentation data invalidates rows. Event handlers always use the
  // latest committed tree, even when a menu stays open across navigation.
  const current = useRef(props);
  useLayoutEffect(() => { current.current = props; });
  const getTree = useCallback(() => current.current, []);
  const canDownload = Boolean(props.noteActions.onDownload);
  const noteActions = useMemo<NoteActionHandlers>(() => ({
    onCopyMarkdown: note => getTree().noteActions.onCopyMarkdown(note),
    onCopyUrl: note => getTree().noteActions.onCopyUrl(note),
    onDelete: note => getTree().noteActions.onDelete(note),
    onDownload: canDownload ? note => getTree().noteActions.onDownload?.(note) : undefined,
    onDuplicate: note => getTree().noteActions.onDuplicate(note),
    onLock: note => getTree().noteActions.onLock(note),
    onMove: note => getTree().noteActions.onMove(note),
    onShare: note => getTree().noteActions.onShare(note),
    onToggleFavorite: note => getTree().noteActions.onToggleFavorite(note),
  }), [getTree, canDownload]);

  return (
    <SidebarGroup>
      <SidebarGroupContent className="min-w-0" {...sectionDrop(props)}>
        <SidebarMenu className="gap-0.5">
          <WorkspaceSectionMenu section={treeId} order={props.order} data={props.data} workspaceId={props.activeWorkspaceId}
            sort={sort} preferences={props.sidebarPreferences} onChange={props.onSetWorkspaceSidebarPreferences}
            onDownload={props.onDownloadWorkspace} active={props.dragTarget === destinationId(treeId, null)} />
          <TreeRows
            model={model} treeId={treeId} sort={sort} entryLimit={props.entryLimit}
            getTree={getTree} noteActions={noteActions} expandedFolders={props.expandedFolders}
            activeNoteId={props.activeNoteId} activeNoteName={props.activeNoteName} activeNoteKey={props.activeNoteKey}
            activeFolderId={props.activeFolderId} activeFileId={props.activeFileId} dragTarget={props.dragTarget}
            folders={props.data.folders} canManageWorkspace={props.data.permissions.canManageWorkspace}
            canDownloadFolder={Boolean(props.onDownloadFolder)}
            folderRename={props.folderRename.session ? props.folderRename : null}
            fileRename={props.fileRename.session ? props.fileRename : null}
          />
          {props.footer}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

const TreeRows = memo(function TreeRows(ctx: TreeRowsProps) {
  const { model, treeId, getTree, sort, path, entryLimit } = ctx;
  const parent = path?.at(-1) ?? null;
  const nested = parent !== null;
  const sorted = useMemo(() => {
    const items = !nested && treeId === "favorites" ? model.favorites : model.children.get(parent) ?? [];
    return sortTreeEntries(items, model, sort);
  }, [model, parent, nested, sort, treeId]);
  const entries = entryLimit === undefined ? sorted : sorted.slice(0, entryLimit);

  return entries.map(({ id, type }) => {
    if (type === "folder") {
      const folder = model.folders.get(id);
      if (!folder || path?.includes(id)) return null;
      return <FolderNode key={`folder:${id}`} ctx={ctx} folder={folder} nested={nested} />;
    }
    if (type === "file") {
      const file = model.files.get(id);
      const rename = ctx.fileRename?.session?.id === id ? ctx.fileRename : null;
      return file && <FileNode key={`file:${id}`} file={file} active={id === ctx.activeFileId}
        treeId={treeId} getTree={getTree} nested={nested} rename={rename} />;
    }
    const note = model.notes.get(id);
    if (!note) return null;
    const key = optimisticNoteIdentityKey(note);
    const selected = id === ctx.activeNoteId;
    return <NoteNode key={`note:${key}`} note={note} active={selected || key === ctx.activeNoteKey}
      name={selected ? ctx.activeNoteName ?? note.name : note.name} actions={ctx.noteActions}
      treeId={treeId} getTree={getTree} nested={nested} />;
  });
});

function FolderNode({ ctx, folder, nested }: { ctx: TreeRowsProps; folder: FolderType; nested: boolean }) {
  const children = ctx.model.children.get(folder.id);
  const open = ctx.expandedFolders[folder.id] ?? false;
  const rename = ctx.folderRename;
  const session = rename?.session;
  const renaming = rename && session?.id === folder.id && session.treeId === ctx.treeId;
  const Row = nested ? SidebarMenuSubItem : SidebarMenuItem;

  return (
    <Row>
      <Collapsible
        className="w-full min-w-0"
        data-sidebar-folder-drop-id={folder.id}
        open={open}
        {...treeDrop(ctx.getTree, { type: "folder", id: folder.id })}
      >
        {renaming ? (
          <RenameRow
            kind="folder" id={folder.id} treeId={ctx.treeId} nested={nested} open={open}
            value={session.draft} error={session.error}
            onChange={rename.setDraft} onCancel={rename.cancel} onSubmit={rename.submit}
          />
        ) : (
          <FolderRow
            folder={folder} nested={nested} open={open} treeId={ctx.treeId} getTree={ctx.getTree}
            active={folder.id === ctx.activeFolderId} dropTarget={ctx.dragTarget === destinationId(ctx.treeId, folder.id)}
            folders={ctx.folders} canManageWorkspace={ctx.canManageWorkspace} canDownloadFolder={ctx.canDownloadFolder}
          />
        )}
        {children?.length ? (
          <CollapsibleContent className="mt-0.5 overflow-clip data-open:animate-folder-in data-closed:animate-folder-out">
            <SidebarMenuSub>
              <TreeRows {...ctx} entryLimit={ctx.treeId === "workspace" ? ctx.entryLimit : undefined} path={[...ctx.path ?? [], folder.id]} />
            </SidebarMenuSub>
          </CollapsibleContent>
        ) : null}
      </Collapsible>
    </Row>
  );
}

const FolderRow = memo(function FolderRow(props: RowProps & {
  folder: FolderType; open: boolean; dropTarget: boolean; folders: FolderType[];
  canDownloadFolder: boolean; canManageWorkspace: boolean;
}) {
  const { getTree, treeId, folder, nested, open, active, dropTarget } = props;
  const Button = nested ? SidebarMenuSubButton : SidebarMenuButton;

  return (
    <ResourceRow>
      <CollapsibleTrigger asChild>
        <Button
          asChild={nested}
          className={cn(
            "min-w-0 text-subtle-foreground group-hover/resource-row:bg-sidebar-accent group-hover/resource-row:text-sidebar-accent-foreground data-[active=true]:text-sidebar-accent-foreground",
            nested && "peer/menu-button pr-8",
            dropTarget && "bg-sidebar-accent text-sidebar-accent-foreground",
          )}
          data-sidebar-folder-id={folder.id}
          data-sidebar-tree-id={treeId}
          {...dragSource(getTree, { type: "folder", id: folder.id }, folder.permissions.canMove)}
          isActive={active}
          onClick={() => getTree().onToggleFolder(folder.id)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            event.stopPropagation();
            getTree().folderRename.start(folder, treeId);
          }}
        >
          {nested ? <button type="button"><Label icon={<Chevron open={open} />} name={folder.name} /></button> : <Label icon={<Chevron open={open} />} name={folder.name} />}
        </Button>
      </CollapsibleTrigger>
      <ResourceActionsMenu label={`Folder actions for ${folder.name}`}>
        <FolderActions getTree={getTree} folder={folder} folders={props.folders}
          canManageWorkspace={props.canManageWorkspace} canDownload={props.canDownloadFolder} />
      </ResourceActionsMenu>
    </ResourceRow>
  );
});

const NoteNode = memo(function NoteNode({ getTree, treeId, nested, note, active, name, actions }: RowProps & {
  note: NoteMetadata; name: string; actions: NoteActionHandlers;
}) {
  const Row = nested ? SidebarMenuSubItem : SidebarMenuItem;
  const Button = nested ? SidebarMenuSubButton : SidebarMenuButton;
  const target: TreeEntry = { type: "note", id: note.id };

  return (
    <Row>
      <ResourceRow {...treeDrop(getTree, target)}>
        <Button
          asChild={nested}
          className={cn(
            "min-w-0 text-subtle-foreground group-hover/resource-row:bg-sidebar-accent group-hover/resource-row:text-sidebar-accent-foreground data-[active=true]:text-sidebar-accent-foreground",
            nested && "peer/menu-button pr-8",
          )}
          data-sidebar-note-id={note.id}
          data-sidebar-tree-id={treeId}
          {...dragSource(getTree, target, note.permissions.canMove)}
          isActive={active}
          onClick={() => getTree().onSelectNote(note.id)}
          onFocus={() => getTree().onPrefetchNote?.(note.id)}
          onPointerEnter={() => getTree().onPrefetchNote?.(note.id)}
          title={name}
        >
          {nested ? <button type="button"><Label icon={<FileText />} name={name} /></button> : <Label icon={<FileText />} name={name} />}
        </Button>
        {!isOptimisticNoteId(note.id) && (
          <ResourceActionsMenu label={`Note actions for ${name}`}>
            <NoteActions
              permissions={note.permissions}
              note={note}
              {...actions}
            />
          </ResourceActionsMenu>
        )}
      </ResourceRow>
    </Row>
  );
});

const FileNode = memo(function FileNode({ getTree, treeId, nested, file, active, rename }: RowProps & {
  file: FileAsset; rename: TreeRowsProps["fileRename"];
}) {
  const Row = nested ? SidebarMenuSubItem : SidebarMenuItem;
  const Button = nested ? SidebarMenuSubButton : SidebarMenuButton;
  const { isMobile, setOpenMobile } = useSidebar();
  const target: TreeEntry = { type: "file", id: file.id };
  const icon = (
    <WorkspaceEntryIcon
      className="size-4 shrink-0"
      contentType={file.mimeType}
      name={file.name}
      kind={file.kind}
    />
  );
  const session = rename?.session;
  const renaming = rename && session?.treeId === treeId;

  return (
    <Row>
      {renaming ? (
        <RenameRow
          kind="file" id={file.id} treeId={treeId} nested={nested} icon={icon} extension={session.extension}
          value={session.draft} error={session.error}
          onChange={rename.setDraft} onCancel={rename.cancel} onSubmit={rename.submit}
        />
      ) : (
        <ResourceRow {...treeDrop(getTree, target)}>
          <Button
            asChild={nested}
            className={cn(
              "min-w-0 text-subtle-foreground group-hover/resource-row:bg-sidebar-accent group-hover/resource-row:text-sidebar-accent-foreground",
              nested && "peer/menu-button pr-8",
            )}
            data-sidebar-file-id={file.id}
            data-sidebar-tree-id={treeId}
            {...dragSource(getTree, target, file.permissions.canMove)}
            isActive={active}
            onClick={() => {
              getTree().onSelectFile(file.id);
              if (isMobile) setOpenMobile(false);
            }}
            title={file.name}
          >
            {nested ? <button type="button"><Label icon={icon} name={file.name} /></button> : <Label icon={icon} name={file.name} />}
          </Button>
          <ResourceActionsMenu label={`File actions for ${file.name}`}>
            <FileActions getTree={getTree} file={file} />
          </ResourceActionsMenu>
        </ResourceRow>
      )}
    </Row>
  );
});
