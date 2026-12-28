import type { WebsocketProvider } from "y-websocket";

import type { WorkspaceUser } from "@/lib/workspace/types";

export type PresenceUser = WorkspaceUser & {
  color: string | null;
  colorLight: string | null;
};

export function readRemotePresenceUsers(provider: WebsocketProvider, currentUserId: string) {
  const usersById = new Map<string, PresenceUser>();

  for (const [clientId, state] of provider.awareness.getStates()) {
    if (clientId === provider.awareness.clientID || !isRecord(state)) {
      continue;
    }

    const user = state.user;
    if (!isRecord(user) || typeof user.id !== "string" || user.id === currentUserId) {
      continue;
    }

    if (!usersById.has(user.id)) {
      usersById.set(user.id, {
        id: user.id,
        name: "displayName" in user ? stringOrNull(user.displayName) : stringOrNull(user.name),
        handle: stringOrNull(user.handle),
        email: stringOrNull(user.email),
        image: stringOrNull(user.image),
        kind: user.kind === "agent" ? "agent" : "user",
        color: stringOrNull(user.color),
        colorLight: stringOrNull(user.colorLight),
      });
    }
  }

  return Array.from(usersById.values()).sort((first, second) =>
    presenceLabel(first).localeCompare(presenceLabel(second)),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function stringOrNull(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function presenceLabel(user: WorkspaceUser) {
  return user.name ?? user.handle ?? user.email ?? user.id;
}
