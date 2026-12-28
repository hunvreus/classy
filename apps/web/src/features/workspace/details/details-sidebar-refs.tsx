import { Link as RouterLink } from "@tanstack/react-router";
import { FileQuestion, Link } from "@/components/icons";

import { ReadFeedback, type ReadState } from "@/components/read-feedback";
import { Skeleton } from "@/components/ui/skeleton";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import type { NoteRefItem, NoteRefs } from "@/lib/workspace/note-api";
import { nameFromPath, parentPathFromPath } from "@/lib/workspace/display";
import { fileTypeByExtension } from "@/lib/workspace/file-types";
import { WorkspaceEntryIcon } from "@/lib/workspace/file-icons";
import {
  DetailsGroupLabel,
} from "@/features/workspace/details/details-sidebar-shared";

export function ReferencesTab({
  read,
  refsView,
}: {
  read: ReadState;
  refsView: NoteRefs | null;
}) {
  const backlinks = refsView?.backlinks ?? [];
  const outbound = refsView?.outbound ?? [];
  if (!read.isPending && !backlinks.length && !outbound.length) {
    return <ReadFeedback query={read} emptyTitle="No links or files yet" />;
  }
  const files = sortRefs(outbound.filter(isFileLikeRef));
  const isLoading = read.isPending;
  const links = sortRefs(outbound.filter((ref) => !isFileLikeRef(ref)));

  return (
    <>
      {!isLoading && <ReadFeedback query={read} />}
      <Backlinks backlinks={backlinks} isLoading={isLoading} />
      <RefsGroup
        isLoading={isLoading}
        items={links}
        label="Links"
      />
      <RefsGroup
        isLoading={isLoading}
        items={files}
        label="Files"
      />
    </>
  );
}

function RefsGroup({
  isLoading,
  items,
  label,
}: {
  isLoading: boolean;
  items: Array<NoteRefItem>;
  label: string;
}) {
  return (
    <SidebarGroup>
      <DetailsGroupLabel count={items.length}>{label}</DetailsGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {isLoading ? (
            <ReferenceSkeletonItems />
          ) : items.length > 0 ? (
            items.map((ref) => <ReferenceItem key={ref.id} item={ref} />)
          ) : null}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

function ReferenceItem({ item }: { item: NoteRefItem }) {
  const { target } = item;
  const meta = refMeta(item);
  const content = (
    <>
      <RefIcon item={item} />
      <span className="min-w-0">
        <span className="block truncate">{refDisplayName(item)}</span>
        {meta && <span className="block truncate text-xs text-muted-foreground">{meta}</span>}
      </span>
    </>
  );
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild size="multiline">
        {target.type === "note" ? (
          <RouterLink from="/$workspaceHandle" to="/$workspaceHandle/notes/$noteId" params={{ noteId: target.id }}>
            {content}
          </RouterLink>
        ) : target.type === "file" ? (
          <RouterLink from="/$workspaceHandle" to="/$workspaceHandle/files/$fileId" params={{ fileId: target.id }}>
            {content}
          </RouterLink>
        ) : target.type === "external" && target.url ? (
          <a href={target.url} rel="noreferrer" target="_blank">{content}</a>
        ) : (
          <span className="opacity-60">{content}</span>
        )}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function RefIcon({ item }: { item: NoteRefItem }) {
  const className = "mt-0.5 size-4 shrink-0 text-muted-foreground";
  if (item.target.type === "note") {
    return <WorkspaceEntryIcon className={className} kind="note" />;
  }
  if (isFileLikeRef(item)) {
    return (
      <WorkspaceEntryIcon
        className={className}
        name={refDisplayName(item)}
        kind="file"
      />
    );
  }
  if (item.target.type === "unresolved") {
    return <FileQuestion className={className} />;
  }

  return <Link className={className} />;
}

function ReferenceSkeletonItems() {
  return (
    <>
      <ReferenceSkeletonItem />
      <ReferenceSkeletonItem />
      <ReferenceSkeletonItem />
    </>
  );
}

function ReferenceSkeletonItem() {
  return (
    <SidebarMenuItem>
      <div className="flex min-h-8 items-start gap-2 px-2 py-1.5">
        <Skeleton className="mt-0.5 size-4 shrink-0" />
        <span className="min-w-0 flex-1 space-y-1">
          <Skeleton className="h-3 w-3/4" />
          <Skeleton className="h-2.5 w-1/2" />
        </span>
      </div>
    </SidebarMenuItem>
  );
}

function sortRefs(items: Array<NoteRefItem>) {
  return [...items].sort((first, second) => {
    const unresolved = Number(first.target.type === "unresolved") - Number(second.target.type === "unresolved");
    if (unresolved !== 0) {
      return unresolved;
    }

    return first.rawHref.localeCompare(second.rawHref);
  });
}

function isFileLikeRef(ref: NoteRefItem) {
  if (ref.target.type === "file") {
    return true;
  }

  if (ref.target.type !== "unresolved") {
    return false;
  }

  return ref.kind === "image" || ref.kind === "embed" || hasKnownFileExtension(ref.rawHref);
}

function refDisplayName(ref: NoteRefItem) {
  if (ref.target.type === "external") {
    return ref.target.name || ref.rawHref;
  }
  if (ref.target.type === "note" || ref.target.type === "file") {
    return ref.target.name || nameFromPath(ref.resolvedPath ?? ref.rawHref);
  }
  return nameFromPath(ref.resolvedPath ?? ref.rawHref);
}

function refMeta(ref: NoteRefItem) {
  if (ref.target.type === "external") return "";
  return parentPathFromPath(ref.resolvedPath ?? ref.rawHref);
}

function hasKnownFileExtension(value: string) {
  const extension = extensionForPath(value);
  if (!extension || extension === value.toLowerCase()) {
    return false;
  }

  return fileTypeByExtension.has(extension);
}

function extensionForPath(value: string) {
  const path = value.split(/[?#]/, 1)[0] ?? "";
  const name = path.split("/").pop() ?? "";
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  return extension && extension !== name.toLowerCase() ? extension : "";
}

export function Backlinks({ backlinks, isLoading }: {
  backlinks: NoteRefs["backlinks"];
  isLoading: boolean;
}) {
  return (
    <SidebarGroup>
      <DetailsGroupLabel count={backlinks.length}>
        Backlinks
      </DetailsGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {isLoading ? (
            <ReferenceSkeletonItems />
          ) : backlinks.length > 0 ? (
            backlinks.map((backlink) => (
              <SidebarMenuItem key={backlink.note.id}>
                <SidebarMenuButton
                  asChild
                  size="multiline"
                >
                  <RouterLink from="/$workspaceHandle" to="/$workspaceHandle/notes/$noteId" params={{ noteId: backlink.note.id }}>
                    <WorkspaceEntryIcon
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                      kind="note"
                    />
                    <span className="min-w-0">
                      <span className="block truncate">
                        {backlink.note.name}
                      </span>
                      {backlink.note.path ? (
                        <span className="block truncate text-xs text-muted-foreground">
                          {backlink.note.path}
                        </span>
                      ) : null}
                    </span>
                  </RouterLink>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))
          ) : null}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
