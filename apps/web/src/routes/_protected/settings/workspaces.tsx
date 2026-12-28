import { createFileRoute, Outlet, useRouterState } from "@tanstack/react-router";

import { WorkspacesPage } from "@/features/settings/workspaces/workspaces-page";

export const Route = createFileRoute("/_protected/settings/workspaces")({
  component: WorkspacesRoute,
});

function WorkspacesRoute() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });

  if (pathname !== "/settings/workspaces") {
    return <Outlet />;
  }

  return <WorkspacesPage />;
}
