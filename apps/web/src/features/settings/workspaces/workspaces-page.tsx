import {
  Link,
} from "@tanstack/react-router";
import { LogOut, Plus, Settings } from "@/components/icons";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ReadFeedback } from "@/components/read-feedback";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { AddWorkspaceDialog } from "@/features/workspace/add-workspace-dialog";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/search-field";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { getWorkspaceFallback } from "@/lib/workspace/display";
import { timePerf } from "@/lib/perf";
import {
  createWorkspace,
  leaveWorkspace,
  listWorkspaces,
} from "@/lib/workspace/api";
import { queryKeys } from "@/lib/query";
import { toast } from "sonner";

type WorkspaceRow = {
  id: string;
  name: string;
  handle: string;
  image: string | null;
  default: boolean;
  role: "owner" | "admin" | "member";
};

function toWorkspaceRows(workspaces: Awaited<ReturnType<typeof listWorkspaces>>["workspaces"]) {
  return workspaces
    .filter((workspace) => workspace.role)
    .map((workspace) => ({
      id: workspace.id,
      name: workspace.name,
      handle: workspace.handle,
      image: workspace.image,
      default: workspace.default,
      role: workspace.role ?? "member",
    }));
}

export function WorkspacesPage() {
  const [error, setError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [workspaceQuery, setWorkspaceQuery] = useState("");
  const [leaveWorkspaceTarget, setLeaveWorkspaceTarget] =
    useState<WorkspaceRow | null>(null);
  const queryClient = useQueryClient();
  const workspacesQuery = useQuery({
    queryFn: () => timePerf("settings.query.workspaces", { source: "workspaces-page" }, listWorkspaces),
    queryKey: queryKeys.workspaces(),
  });
  const workspaces = useMemo(
    () => toWorkspaceRows(workspacesQuery.data?.workspaces ?? []),
    [workspacesQuery.data?.workspaces],
  );
  const loading = workspacesQuery.isPending;

  const createWorkspaceMutation = useMutation({
    mutationFn: ({ handle, name }: { handle: string; name: string }) => createWorkspace(name, handle),
    onSuccess: (workspace) => {
      queryClient.setQueryData<Awaited<ReturnType<typeof listWorkspaces>>>(queryKeys.workspaces(), (current) => ({
        workspaces: [...(current?.workspaces ?? []), workspace].sort((a, b) => a.name.localeCompare(b.name)),
      }));
      toast.success("Workspace created.");
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces() });
    },
  });

  const leaveWorkspaceMutation = useMutation({
    mutationFn: (workspace: WorkspaceRow) => leaveWorkspace(workspace.id),
    onMutate: async (workspace) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.workspaces() });
      const previous = queryClient.getQueryData<Awaited<ReturnType<typeof listWorkspaces>>>(queryKeys.workspaces()) ?? null;
      queryClient.setQueryData<Awaited<ReturnType<typeof listWorkspaces>>>(queryKeys.workspaces(), (current) => ({
        workspaces: current?.workspaces.filter((entry) => entry.id !== workspace.id) ?? [],
      }));
      return { previous };
    },
    onError: (leaveError, _workspace, context) => {
      if (context?.previous) {
        queryClient.setQueryData(queryKeys.workspaces(), context.previous);
      }
      setError(leaveError instanceof Error ? leaveError.message : "Unable to leave workspace.");
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces() });
    },
  });
  const saving = createWorkspaceMutation.isPending || leaveWorkspaceMutation.isPending;

  const filteredWorkspaces = useMemo(() => {
    const query = workspaceQuery.trim().toLowerCase();
    if (!query) {
      return workspaces;
    }

    return workspaces.filter((workspace) => {
      const haystack = `${workspace.name}\n${workspace.handle}`.toLowerCase();
      return haystack.includes(query);
    });
  }, [workspaces, workspaceQuery]);

  async function onCreateWorkspace(name: string, handle: string) {
    setError(null);
    await createWorkspaceMutation.mutateAsync({ handle, name });
  }

  async function onLeaveWorkspace(workspace: WorkspaceRow) {
    if (workspace.default || workspace.role === "owner") {
      return;
    }

    setError(null);
    await leaveWorkspaceMutation.mutateAsync(workspace).catch(() => undefined);
  }

  return (
    <div className="space-y-10">
      <AlertDialog
        onOpenChange={(open) => {
          if (!open) {
            setLeaveWorkspaceTarget(null);
          }
        }}
        open={!!leaveWorkspaceTarget}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave workspace?</AlertDialogTitle>
            <AlertDialogDescription>
              {leaveWorkspaceTarget
                ? `You will lose access to "${leaveWorkspaceTarget.name}".`
                : "You will lose access to this workspace."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel variant="ghost">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (leaveWorkspaceTarget) {
                  void onLeaveWorkspace(leaveWorkspaceTarget);
                }
                setLeaveWorkspaceTarget(null);
              }}
              variant="destructive"
            >
              Leave workspace
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <section className="scroll-mt-6 space-y-2" id="workspaces">
        <h1 className="text-2xl font-semibold">Workspaces</h1>
        <p className="text-sm text-muted-foreground">
          Create and manage your workspaces.
        </p>
      </section>

      <section className="scroll-mt-6 space-y-4" id="workspace-list">
        <div className="flex flex-wrap items-center gap-3">
          <SearchInput
            className="w-56"
            disabled={workspaces.length === 0}
            onChange={(event) => setWorkspaceQuery(event.target.value)}
            placeholder="Search name or handle"
            value={workspaceQuery}
          />
          <AddWorkspaceDialog
            disabled={loading}
            onCreate={onCreateWorkspace}
            onOpenChange={setDialogOpen}
            open={dialogOpen}
            trigger={
              <Button className="ml-auto" disabled={loading} type="button">
                <Plus data-icon="inline-start" />
                Add workspace
              </Button>
            }
          />
        </div>

        {loading ? (
            <div className="rounded-lg border bg-card">
              <div className="flex h-17 items-center justify-between gap-3 p-4">
                <div className="flex min-w-0 items-center gap-3">
                  <Skeleton className="size-10 rounded-lg" />
                  <div className="space-y-1">
                    <Skeleton className="h-4 w-28" />
                    <Skeleton className="h-4 w-20" />
                  </div>
              </div>
              <div className="flex items-center gap-2">
                <Button disabled type="button" variant="outline">
                  <Settings data-icon="inline-start" />
                  Settings
                </Button>
                <Button disabled type="button" variant="outline">
                  <LogOut data-icon="inline-start" />
                  Leave
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="divide-y rounded-lg border bg-card">
            <ReadFeedback
              query={workspacesQuery}
              emptyTitle={filteredWorkspaces.length ? undefined : workspaces.length ? "No matching workspaces" : "No workspaces yet"}
            />
            {filteredWorkspaces.map((workspace) => (
              <div
                className="flex items-center justify-between gap-3 p-4"
                key={workspace.id}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar seed={workspace.id} shape="square" tone="muted">
                    <AvatarImage alt={workspace.name} src={workspace.image ?? undefined} />
                    <AvatarFallback>
                      {getWorkspaceFallback(workspace.name)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex h-3.5 items-center gap-2">
                      <Label className="truncate">{workspace.name}</Label>
                      {workspace.default ? <DefaultBadge /> : null}
                    </div>
                    <p className="truncate text-sm text-muted-foreground">
                      {workspace.handle}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <Button asChild type="button" variant="outline">
                    <Link
                      params={{ workspaceId: workspace.id }}
                      to="/settings/workspaces/$workspaceId"
                  >
                      <Settings data-icon="inline-start" />
                      Settings
                    </Link>
                  </Button>
                  <Button
                    disabled={saving || workspace.default || workspace.role === "owner"}
                    onClick={() => setLeaveWorkspaceTarget(workspace)}
                    type="button"
                    variant="outline"
                  >
                    <LogOut data-icon="inline-start" />
                    Leave
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}

function DefaultBadge() {
  return (
    <span className="rounded-md border px-2 py-0.5 text-[10px] text-muted-foreground">
      Default
    </span>
  );
}
