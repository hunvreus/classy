import { createFileRoute } from "@tanstack/react-router";

import { PreferencesPage } from "@/features/settings/preferences-page";

export const Route = createFileRoute("/_protected/settings/preferences")({
  component: PreferencesPage,
});
