import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { FolderPlus, PencilEdit, Trash2 } from "@/components/icons";
import {
  Sidebar as UiSidebar, SidebarContent, SidebarGroup, SidebarGroupContent,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem,
} from "@/components/ui/sidebar";
import { FileSync } from "@/features/settings/workspaces/file-sync";
import { useDesktopHost } from "@/lib/desktop";
import type { EditorPreferences } from "@/lib/editor/preferences";
import { defaultWorkspaceSidebarPreferences, type WorkspaceSidebarPreferences } from "@/lib/user/config";
import { cn } from "@/lib/utils";
import type { WorkspaceUser } from "@/lib/workspace/types";
import { useSidebarScroll } from "../scroll";
import { trashDrop } from "./drag";
import { WorkspaceSidebarFooter, WorkspaceSidebarHeader } from "./navigation";
import { useSidebarNotifications } from "./notifications";
import type { SectionOrder } from "./section";
import { SidebarShowMore } from "./show-more";
import { buildTreeModel } from "./tree";
import { WorkspacePicker } from "./workspace-picker";
import { WorkspaceTree, type TreeOptions } from "./workspace-tree";

type WorkspaceSidebarProps = TreeOptions & {
  activeTrash: boolean;
  currentUser: WorkspaceUser;
  onCreateWorkspace: (name: string, handle: string) => Promise<void>;
  onOpenSearch: () => void;
  onOpenShortcuts: () => void;
  onSignOut: () => void;
  preferences: EditorPreferences;
};

export function WorkspaceSidebar(props: WorkspaceSidebarProps) {
  const server = useDesktopHost();
  const notifications = useSidebarNotifications();
  const { contentScrolled, contentRef, attachContent, moreBelow } = useSidebarScroll();
  const [favoritesExpanded, setFavoritesExpanded] = useState(false);
  const [favoriteExpandedFolders, setFavoriteExpandedFolders] = useState<
    Record<string, boolean>
  >({});
  const treeModel = useMemo(() => buildTreeModel(props.data), [props.data.files, props.data.folders, props.data.notes]);
  const favoriteEntries = treeModel.favorites;
  const sidebarPreferences = workspaceSidebarPreferences(props.preferences, props.activeWorkspaceId);
  const showFavorites = sidebarPreferences.showFavorites && favoriteEntries.length > 0;
  const order: SectionOrder = {
    sections: sidebarPreferences.sectionOrder.filter(section => section !== "favorites" || showFavorites),
    move(section, delta) {
      const neighbor = order.sections[order.sections.indexOf(section) + delta];
      if (!neighbor) return;
      props.onSetWorkspaceSidebarPreferences(props.activeWorkspaceId, {
        sectionOrder: [...sidebarPreferences.sectionOrder].reverse(),
      });
    },
  };
  const trash = trashDrop(props, treeModel);
  const { tree, kind, id } = revealTarget(props);
  useEffect(() => {
    if (!id) return;
    const selector = '[data-sidebar-tree-id="' + CSS.escape(tree) +
      '"][data-sidebar-' + kind + '-id="' + CSS.escape(id) + '"]';
    contentRef.current?.querySelector<HTMLElement>(selector)?.scrollIntoView({ block: "nearest" });
  }, [contentRef, tree, kind, id]);

  return (
    <UiSidebar>
      <WorkspaceSidebarHeader
        scrolled={contentScrolled}
        onSearch={props.onOpenSearch}
        picker={
          <WorkspacePicker
            activeWorkspaceId={props.activeWorkspaceId}
            canManageWorkspace={props.data.permissions.canManageWorkspace}
            workspaces={props.data.workspaces}
            onCreateWorkspace={props.onCreateWorkspace}
          />
        }
      >
        <SidebarMenuItem>
          <SidebarMenuButton
            className="text-subtle-foreground md:h-7.5"
            disabled={!props.data.permissions.canCreateRootEntries}
            onClick={() => props.onCreateNote(null)}
            type="button"
          >
            <PencilEdit />
            New note
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarMenuButton
            className="text-subtle-foreground md:h-7.5"
            disabled={!props.data.permissions.canCreateRootEntries}
            onClick={() => props.onCreateFolder(null, "workspace")}
            type="button"
          >
            <FolderPlus />
            New folder
          </SidebarMenuButton>
        </SidebarMenuItem>
      </WorkspaceSidebarHeader>

      <SidebarContent ref={attachContent}>
        <div className="flex shrink-0 flex-col">
          {order.sections.map(treeId => (
            <WorkspaceTree
              {...props}
              key={treeId}
              treeId={treeId}
              model={treeModel}
              order={order}
              sidebarPreferences={sidebarPreferences}
              expandedFolders={treeId === "favorites" ? favoriteExpandedFolders : props.expandedFolders}
              onToggleFolder={treeId === "favorites" ? id => setFavoriteExpandedFolders(current => ({
                ...current, [id]: !current[id],
              })) : props.onToggleFolder}
              entryLimit={treeId === "favorites" && !favoritesExpanded ? 5 : undefined}
              footer={treeId === "favorites" && favoriteEntries.length > 5 && (
                <SidebarShowMore expanded={favoritesExpanded} onClick={() => setFavoritesExpanded(value => !value)} />
              )}
            />
          ))}
          {props.data.permissions.canUseTrash && (
            <SidebarGroup>
              <SidebarGroupContent>
                <SidebarMenu className="gap-0.5">
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      asChild
                      className={cn(
                        "text-subtle-foreground",
                        trash.active && "bg-sidebar-accent text-sidebar-accent-foreground",
                      )}
                      isActive={props.activeTrash}
                      {...trash.handlers}
                    >
                      <Link params={{ workspaceHandle: props.data.workspace.handle }} to="/$workspaceHandle/trash">
                        <Trash2 />
                        Trash
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          )}
        </div>
      </SidebarContent>

      <WorkspaceSidebarFooter
        moreBelow={moreBelow}
        account={{ currentUser: props.currentUser, onSignOut: props.onSignOut }}
        onOpenShortcuts={props.onOpenShortcuts}
        notifications={notifications}
        server={server}
        sync={<FileSync workspace={props.activeWorkspaceId} compact />}
      />
    </UiSidebar>
  );
}

function revealTarget(props: WorkspaceSidebarProps) {
  const file = props.fileRename.session;
  const folder = props.folderRename.session;
  if (file?.treeId) return { tree: file.treeId, kind: "file", id: file.id };
  if (folder?.treeId) return { tree: folder.treeId, kind: "folder", id: folder.id };
  if (props.activeFileId) return { tree: "workspace", kind: "file", id: props.activeFileId };
  if (props.activeFolderId) return { tree: "workspace", kind: "folder", id: props.activeFolderId };
  return { tree: "workspace", kind: "note", id: props.activeNoteId };
}

function workspaceSidebarPreferences(
  preferences: EditorPreferences,
  workspaceId: string,
): WorkspaceSidebarPreferences {
  const workspacePreferences = preferences.sidebar.workspaces[workspaceId];
  return {
    ...defaultWorkspaceSidebarPreferences,
    ...workspacePreferences,
    sections: {
      ...defaultWorkspaceSidebarPreferences.sections,
      ...workspacePreferences?.sections,
    },
  };
}
