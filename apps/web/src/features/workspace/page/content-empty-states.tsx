import { Link } from "@tanstack/react-router";

import { EmptyIllustration } from "../empty-illustration";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";

export function UnavailableState({
  folderUnavailable,
}: {
  folderUnavailable: boolean;
}) {
  return (
    <main className="flex min-h-0 flex-1 items-center justify-center bg-background px-6">
      <Empty>
        <EmptyHeader>
          <EmptyTitle aria-level={1} role="heading">
            {folderUnavailable ? "Folder unavailable" : "Note unavailable"}
          </EmptyTitle>
          <EmptyDescription>
            {folderUnavailable
              ? "This folder does not exist or you do not have access to it."
              : "This note does not exist or you do not have access to it."}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex-row justify-center gap-2">
          <Button size="sm" asChild variant="outline">
            <Link to="/">Go home</Link>
          </Button>
        </EmptyContent>
      </Empty>
    </main>
  );
}

export function WorkspaceEmptyState({ onCreate }: { onCreate?: () => void }) {
  return (
    <main className="flex min-h-0 flex-1 items-center justify-center px-6">
      <Empty>
        <EmptyHeader>
          <EmptyIllustration kind="workspace" />
          <EmptyTitle aria-level={1} role="heading">This workspace is empty</EmptyTitle>
        </EmptyHeader>
        {onCreate && (
          <EmptyContent className="flex-row justify-center gap-2">
            <Button size="sm" onClick={onCreate}>Create your first note</Button>
          </EmptyContent>
        )}
      </Empty>
    </main>
  );
}

export function FolderEmptyState() {
  return (
    <main className="flex min-h-0 flex-1 items-center justify-center bg-background px-6">
      <Empty>
        <EmptyHeader>
          <EmptyTitle aria-level={1} role="heading">This folder is empty</EmptyTitle>
          <EmptyDescription>There are no notes in this folder yet.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </main>
  );
}
