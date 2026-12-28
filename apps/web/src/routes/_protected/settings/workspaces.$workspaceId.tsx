import { createFileRoute } from "@tanstack/react-router";

import { WorkspaceDetailPage } from "@/features/settings/workspaces/workspace-detail-page";

export const Route = createFileRoute("/_protected/settings/workspaces/$workspaceId")({
  component: WorkspaceDetailRoute,
});

function WorkspaceDetailRoute() {
  const { workspaceId } = Route.useParams();
  const { session } = Route.useRouteContext();

  if (!session) return null;
  return <WorkspaceDetailPage key={workspaceId} userId={session.user.id} workspaceId={workspaceId} />;
}
