import { lazy, Suspense, useState } from "react";
import { toast } from "sonner";
import {
  ArrowDownUp, ArrowDownToLine, ArrowUpToLine, EyeOff, Share, Star, StarOff, Trash2, Download,
} from "@/components/icons";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { MarkdownLogo, NotionLogo, ObsidianLogo } from "@/features/workspace/imports/import-icons";
import type { ImportSource } from "@/lib/imports/api";
import type { SidebarSection, SidebarSort, WorkspaceSidebarPreferences } from "@/lib/user/config";
import { fileContentUrl } from "@/lib/workspace/file-api";
import type { FileAsset, Folder as FolderType, WorkspaceData } from "@/lib/workspace/types";
import type { EntryRename } from "../state/use-entry-rename";
import { MoveSectionItems, SectionHeader, type SectionOrder } from "./section";

export type TreeMenuOptions = {
  data: WorkspaceData;
  expandedFolders: Record<string, boolean>;
  onCreateFolder: (parentFolderId: string | null, treeId?: string) => void;
  onCreateNote: (parentFolderId: string | null) => void;
  onDeleteFolder: (folder: FolderType) => void;
  onDeleteFile: (file: FileAsset) => void;
  onDownloadFolder?: (folder: FolderType) => void;
  onMoveFile: (file: FileAsset) => void;
  onMoveFolder: (folder: FolderType) => void;
  onShareFolder: (folder: FolderType) => void;
  onToggleFileFavorite: (file: FileAsset) => void;
  onToggleFolderFavorite: (folder: FolderType) => void;
  fileRename: EntryRename;
  folderRename: EntryRename;
  onToggleFolder: (folderId: string) => void;
};

const WorkspaceImportDialog = lazy(() =>
  import("@/features/workspace/imports/import-dialog").then((module) => ({
    default: module.WorkspaceImportDialog,
  })),
);

export function WorkspaceSectionMenu({ section, order, data, workspaceId, sort, preferences, onChange, onDownload, active }: {
  section: SidebarSection;
  order: SectionOrder;
  workspaceId: string;
  sort: SidebarSort;
  data: WorkspaceData;
  preferences: WorkspaceSidebarPreferences;
  onChange: (workspaceId: string, patch: Partial<WorkspaceSidebarPreferences>) => void;
  onDownload: () => void;
  active: boolean;
}) {
  const title = section === "workspace" ? "Workspace" : "Favorites";
  const importDialog = useImportDialog({ folders: data.folders, workspaceId });
  const sortLabel = sort === "updated" ? "Last updated" : sort === "created" ? "Last created" : "Name";

  return (
    <>
      <SectionHeader title={title} active={active}>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <ArrowDownUp />
            Sort by: {sortLabel}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-44">
            <DropdownMenuRadioGroup
              onValueChange={(value) => {
                if (value === "name" || value === "updated" || value === "created") {
                  onChange(workspaceId, {
                    sections: {
                      ...preferences.sections,
                      [section]: {
                        sort: value,
                      },
                    },
                  });
                }
              }}
              value={sort}
            >
              <DropdownMenuRadioItem value="name">Name</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="updated">Last updated</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="created">Last created</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <MoveSectionItems order={order} section={section} />
        {section === "favorites" ? (
          <DropdownMenuItem
            onSelect={() => {
              onChange(workspaceId, { showFavorites: false });
              toast("Favorites hidden.", {
                action: {
                  label: "Undo",
                  onClick: () => {
                    onChange(workspaceId, { showFavorites: true });
                  },
                },
              });
            }}
          >
            <EyeOff />
            Hide section
          </DropdownMenuItem>
        ) : null}
        {section === "workspace" && data.permissions.canManageWorkspace ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onDownload}>
              <ArrowUpToLine />
              Export...
            </DropdownMenuItem>
            {importDialog.menu}
          </>
        ) : null}
      </SectionHeader>
      {importDialog.dialog}
    </>
  );
}

function useImportDialog({
  destinationFolderId,
  folders,
  workspaceId,
}: {
  destinationFolderId?: string;
  folders: Array<FolderType>;
  workspaceId: string;
}) {
  const [source, setSource] = useState<ImportSource>("markdown");
  const [open, setOpen] = useState(false);

  function select(nextSource: ImportSource) {
    setSource(nextSource);
    setOpen(true);
  }

  return {
    menu: (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <ArrowDownToLine />
          Import...
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="w-56">
          <DropdownMenuItem onSelect={() => select("markdown")}>
            <MarkdownLogo className="size-4" />
            Import Markdown files
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => select("obsidian")}>
            <ObsidianLogo className="size-4" />
            Import from Obsidian
          </DropdownMenuItem>
          <DropdownMenuItem disabled>
            <NotionLogo className="size-4" />
            Import from Notion
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    ),
    dialog: open ? (
      <Suspense fallback={null}>
        <WorkspaceImportDialog
          folders={folders}
          initialDestinationFolderId={destinationFolderId}
          initialSource={source}
          onOpenChange={setOpen}
          open={open}
          workspaceId={workspaceId}
        />
      </Suspense>
    ) : null,
  };
}

type MenuEvents = () => TreeMenuOptions & { treeId: string };

export function FolderActions({
  getTree, folder, folders, canDownload, canManageWorkspace,
}: {
  getTree: MenuEvents;
  folder: FolderType;
  folders: FolderType[];
  canDownload: boolean;
  canManageWorkspace: boolean;
}) {
  const importDialog = useImportDialog({
    destinationFolderId: folder.id,
    folders,
    workspaceId: folder.workspaceId,
  });

  return (
    <>
      <DropdownMenuContent align="end" className="min-w-36">
        <DropdownMenuItem disabled={!folder.permissions.canShare} onSelect={() => getTree().onShareFolder(folder)}><Share /> Share...</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!folder.permissions.canFavorite} onSelect={() => getTree().onToggleFolderFavorite(folder)}>
          {folder.favorite ? <StarOff /> : <Star />} {folder.favorite ? "Unfavorite" : "Favorite"}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!folder.permissions.canCreateChildren} inset onSelect={() => getTree().onCreateNote(folder.id)}>New note</DropdownMenuItem>
        <DropdownMenuItem
          disabled={!folder.permissions.canCreateChildren}
          inset
          onSelect={() => {
            const ctx = getTree();
            if (!ctx.expandedFolders[folder.id]) ctx.onToggleFolder(folder.id);
            ctx.onCreateFolder(folder.id, ctx.treeId);
          }}
        >
          New folder
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!folder.permissions.canRename} inset onSelect={() => getTree().folderRename.start(folder, getTree().treeId)}>Rename</DropdownMenuItem>
        <DropdownMenuItem disabled={!folder.permissions.canMove} inset onSelect={() => getTree().onMoveFolder(folder)}>Move...</DropdownMenuItem>
        {canDownload && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => getTree().onDownloadFolder?.(folder)}><ArrowUpToLine /> Export...</DropdownMenuItem>
          </>
        )}
        {canManageWorkspace ? importDialog.menu : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!folder.permissions.canDelete} onSelect={() => getTree().onDeleteFolder(folder)} variant="destructive"><Trash2 /> Delete</DropdownMenuItem>
      </DropdownMenuContent>
      {importDialog.dialog}
    </>
  );
}

export function FileActions({
  getTree,
  file,
}: {
  getTree: MenuEvents;
  file: FileAsset;
}) {
  return (
    <DropdownMenuContent align="end" className="min-w-36">
      <DropdownMenuItem disabled={!file.permissions.canFavorite} onSelect={() => getTree().onToggleFileFavorite(file)}>
        {file.favorite ? <StarOff /> : <Star />} {file.favorite ? "Unfavorite" : "Favorite"}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={!file.permissions.canRename} inset onSelect={() => getTree().fileRename.start(file, getTree().treeId)}>Rename</DropdownMenuItem>
      <DropdownMenuItem disabled={!file.permissions.canMove} inset onSelect={() => getTree().onMoveFile(file)}>Move...</DropdownMenuItem>
      <DropdownMenuItem asChild>
        <a download href={fileContentUrl(file.workspaceId, file.id)}>
          <Download /> Download
        </a>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={!file.permissions.canDelete} onSelect={() => getTree().onDeleteFile(file)} variant="destructive"><Trash2 /> Delete</DropdownMenuItem>
    </DropdownMenuContent>
  );
}
