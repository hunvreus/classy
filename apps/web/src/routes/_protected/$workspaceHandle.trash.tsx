import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_protected/$workspaceHandle/trash")({
  component: WorkspaceTrashPage,
});

function WorkspaceTrashPage() {
  // Marker route: the persistent workspace shell reads this route's params.
  return null;
}
