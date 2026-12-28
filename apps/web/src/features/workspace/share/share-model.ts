import type {
  PublicShareAccessLevel,
  ResourceSharesView,
  ShareAccessLevel,
  ShareResourceType,
} from "@/lib/shares/api";

export type ShareTarget = {
  resourceType: ShareResourceType;
  resourceId: string;
  workspaceId: string;
  label: string;
};

export type ShareAction = "invite" | null;

export type ShareEntry =
  | {
      kind: "share";
      id: string;
      email: string;
      handle: string | null;
      name: string;
      image: string | null;
      accessLevel: ShareAccessLevel;
      ignored: boolean;
    }
  | {
      kind: "invite";
      id: string;
      email: string;
      name: string;
      image: null;
      accessLevel: ShareAccessLevel;
    };

export const ACCESS_LEVELS: Array<{ value: ShareAccessLevel; label: string }> = [
  { value: "view", label: "Can view" },
  { value: "comment", label: "Can comment" },
  { value: "edit", label: "Can edit" },
  { value: "full_access", label: "Full access" },
];

export const GENERAL_ACCESS_LEVELS: Array<{
  value: PublicShareAccessLevel;
  label: string;
}> = [
  { value: "off", label: "Restricted" },
  { value: "view", label: "Can view" },
  { value: "comment", label: "Can comment" },
  { value: "edit", label: "Can edit" },
];

export const ACCESS_LABEL: Record<"off" | ShareAccessLevel, string> = {
  off: "Restricted",
  view: "Can view",
  comment: "Can comment",
  edit: "Can edit",
  full_access: "Full access",
};

type Subject = Pick<ShareEntry, "kind" | "id">

export type Edit =
  | { action: "public"; accessLevel: PublicShareAccessLevel }
  | { action: "access"; entry: Subject; accessLevel: ShareAccessLevel }
  | { action: "remove"; entry: Subject };

export function applyEdit(view: ResourceSharesView, edit: Edit): ResourceSharesView {
  if (edit.action === "public") return { ...view, publicAccess: edit.accessLevel };
  const { entry } = edit;
  function update<T extends { accessLevel: ShareAccessLevel }>(rows: T[], match: (row: T) => boolean) {
    if (edit.action === "remove") return rows.filter(row => !match(row));
    return rows.map(row => match(row) ? { ...row, accessLevel: edit.accessLevel } : row);
  }
  return entry.kind === "share"
    ? { ...view, shares: update(view.shares, share => share.granteeId === entry.id) }
    : { ...view, invites: update(view.invites, invite => invite.id === entry.id) };
}

export function shareEntries(view: ResourceSharesView): ShareEntry[] {
  return [
    ...view.shares.map(({ granteeId, user, accessLevel, ignored }) => ({
      kind: "share" as const, ...user, id: granteeId, accessLevel, ignored,
    })),
    ...view.invites.map(({ id, email, accessLevel }) => ({
      kind: "invite" as const, id, email, name: email, image: null, accessLevel,
    })),
  ];
}
