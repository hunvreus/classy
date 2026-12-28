import { createFileRoute } from "@tanstack/react-router";

import { ExportsPage } from "@/features/settings/exports-page";

export const Route = createFileRoute("/_protected/settings/exports")({
  component: ExportsPage,
});
