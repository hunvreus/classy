import { createFileRoute } from "@tanstack/react-router";

import { NotFoundPage } from "@/features/app/not-found-page";
import { SettingsLayout } from "@/features/settings/settings-layout";

export const Route = createFileRoute("/_protected/settings")({
  component: SettingsLayout,
  notFoundComponent: NotFoundPage,
});
