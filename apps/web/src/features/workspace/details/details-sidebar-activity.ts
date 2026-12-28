import {
  commentPreview,
  userLabel,
} from "@/features/workspace/comments/utils";
import type {
  CommentThread,
  NoteHistoryVersion,
  ResolvedCommentAnchor,
  WorkspaceUser,
} from "@/lib/workspace/types";
import type { NoteActivityEvent } from "@/lib/workspace/note-api";

export type ActivityItem = {
  action: ActivityItemAction | null;
  actors: Array<WorkspaceUser>;
  createdAt: string;
  icon: ActivityIcon;
  id: string;
  label: string;
  versionId: string | null;
};

type ActivityItemAction =
  | { type: "comment"; threadId: string }
  | { type: "share" }
  | { type: "version"; versionId: string };

export type ActivityIcon =
  | "comment"
  | "commentAdded"
  | "commentResolved"
  | "copy"
  | "created"
  | "locked"
  | "moved"
  | "renamed"
  | "ref"
  | "refConflict"
  | "restored"
  | "share"
  | "trashed"
  | "unlocked"
  | "view"
  | "version";

export type ActivityGroup = {
  heading: string;
  items: Array<ActivityItem>;
};

export function activityItemsFromVersions(
  versions: Array<NoteHistoryVersion>,
  userId: string,
): Array<ActivityItem> {
  return versions.filter((version) => !version.current && version.number > 1).map((version) => {
    return {
      actors: version.actors,
      action: { type: "version", versionId: version.id },
      createdAt: version.createdAt,
      icon: "version",
      id: `version:${version.id}`,
      label: `Note updated by ${formatActivityUsers(version.actors, userId)}`,
      versionId: version.id,
    };
  });
}

export function activityItemsFromComments(
  comments: Array<CommentThread>,
  resolvedAnchors: Array<ResolvedCommentAnchor>,
  userId: string,
): Array<ActivityItem> {
  const items: Array<ActivityItem> = [];

  for (const thread of comments) {
    const inScope = resolvedAnchors.some((anchor) => commentThreadMatchesAnchor(thread, anchor));
    const action = inScope ? { type: "comment" as const, threadId: thread.id } : null;

    for (const message of thread.messages) {
      items.push({
        actors: [message.user],
        action,
        createdAt: message.createdAt,
        icon: "commentAdded",
        id: `comment:${message.id}`,
        label: `Comment added by ${formatActivityUsers([message.user], userId)}`,
        versionId: null,
      });
    }

    if (thread.resolvedAt) {
      const user = thread.resolvedBy;
      items.push({
        actors: user ? [user] : [],
        action,
        createdAt: thread.resolvedAt,
        icon: "commentResolved",
        id: `resolved:${thread.id}`,
        label: `Comment resolved by ${user ? formatActivityUsers([user], userId) : "someone"}`,
        versionId: null,
      });
    }
  }

  return items;
}

export function activityItemsFromEvents(events: Array<NoteActivityEvent>, userId: string): Array<ActivityItem> {
  return events.map((event) => {
    const actors = event.actor ? [event.actor] : [];
    const actor = formatActivityUsers(actors, userId);

    return {
      actors,
      action: actionForEvent(event),
      createdAt: event.createdAt,
      icon: iconForEvent(event),
      id: `event:${event.id}`,
      label: labelForEvent(event, actor),
      versionId: null,
    };
  });
}

export function groupActivityItems(
  items: Array<ActivityItem>,
  limit: number,
): Array<ActivityGroup> {
  const groups: Array<ActivityGroup> = [
    { heading: "Today", items: [] },
    { heading: "Yesterday", items: [] },
    { heading: "Past week", items: [] },
    { heading: "Past 30 days", items: [] },
    { heading: "Others", items: [] },
  ];
  const buckets = recentBuckets();

  const latestItems = [...items]
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
    .slice(0, limit);

  for (const item of latestItems) {
    const time = Date.parse(item.createdAt);
    if (time >= buckets.today) {
      groups[0].items.push(item);
    } else if (time >= buckets.yesterday) {
      groups[1].items.push(item);
    } else if (time >= buckets.pastWeek) {
      groups[2].items.push(item);
    } else if (time >= buckets.past30Days) {
      groups[3].items.push(item);
    } else {
      groups[4].items.push(item);
    }
  }

  return groups.filter((group) => group.items.length > 0);
}

export function formatActivityUsers(users: Array<WorkspaceUser>, userId?: string) {
  if (users.length === 0) return "Unknown user";
  const names = users.map((user) => user.id === userId ? "you" : userLabel(user, "User"));
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;

  return `${names[0]} and ${names.length - 1} others`;
}

export function commentThreadMatchesAnchor(
  thread: CommentThread,
  anchor: ResolvedCommentAnchor,
) {
  return anchor.threadId === thread.id || anchor.threadId === thread.clientId;
}

export function commentThreadLabel(thread: CommentThread) {
  return (
    commentPreview(thread.messages[0]?.body) ||
    commentPreview(thread.createdText) ||
    "Comment"
  );
}

function actionForEvent(event: NoteActivityEvent): ActivityItemAction | null {
  if (event.type === "share.created" || event.type === "share.updated" || event.type === "share.removed") {
    return { type: "share" };
  }

  return null;
}

function labelForEvent(event: NoteActivityEvent, actor: string) {
  switch (event.type) {
    case "note.created":
      return `Note created by ${actor}`;
    case "note.renamed":
      return `Note renamed by ${actor}`;
    case "note.moved":
      return `Note moved by ${actor}`;
    case "note.locked":
      return `Note locked by ${actor}`;
    case "note.unlocked":
      return `Note unlocked by ${actor}`;
    case "note.trashed":
      return `Note trashed by ${actor}`;
    case "note.restored":
      return `Note restored by ${actor}`;
    case "note.duplicated":
      return `Note duplicated by ${actor}`;
    case "share.created":
      return `Share created by ${actor}`;
    case "share.updated":
      return `Share updated by ${actor}`;
    case "share.removed":
      return `Share removed by ${actor}`;
    case "ref.rewritten":
      return `Reference updated by ${actor}`;
    case "ref.rewrite_conflict":
      return `Reference conflict found by ${actor}`;
  }
}

function iconForEvent(event: NoteActivityEvent): ActivityIcon {
  switch (event.type) {
    case "note.created":
      return "created";
    case "note.renamed":
      return "renamed";
    case "note.moved":
      return "moved";
    case "note.locked":
      return "locked";
    case "note.unlocked":
      return "unlocked";
    case "note.trashed":
      return "trashed";
    case "note.restored":
      return "restored";
    case "note.duplicated":
      return "copy";
    case "share.created":
    case "share.updated":
    case "share.removed":
      return "share";
    case "ref.rewritten":
      return "ref";
    case "ref.rewrite_conflict":
      return "refConflict";
  }
}

function recentBuckets() {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 24 * 60 * 60 * 1000;

  return {
    today,
    yesterday: today - day,
    pastWeek: today - 7 * day,
    past30Days: today - 30 * day,
  };
}
