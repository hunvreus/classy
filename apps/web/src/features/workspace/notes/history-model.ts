import { lineChanges } from "@classy/contracts/line-changes";
import type { NoteHistoryVersion, WorkspaceUser } from "@/lib/workspace/types";

export type HistoryItem = {
  id: string;
  createdAt: string;
  actors: Array<WorkspaceUser>;
  current: boolean;
  version: NoteHistoryVersion;
};

export type DiffLine = {
  afterLine: number | null;
  beforeLine: number | null;
  id: string;
  kind: "added" | "changed" | "removed" | "same";
  segments?: Array<DiffSegment>;
  value: string;
};

export type DiffSegment = {
  kind: "added" | "removed" | "same";
  value: string;
};

const historyDateFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export function formatHistoryDate(value: string) {
  const time = Date.parse(value);
  return Number.isNaN(time) ? value : historyDateFormatter.format(time);
}

export function flattenHistory(versions: Array<NoteHistoryVersion>) {
  const items = versions.map((version) => ({
    id: version.id,
    createdAt: version.createdAt,
    actors: version.actors,
    current: version.current,
    version,
  }));

  return items.sort(
    (left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt),
  );
}

export function findPreviousItem(items: Array<HistoryItem>, number: number) {
  return (
    items
      .filter((item) => item.version.number < number)
      .sort((left, right) => right.version.number - left.version.number)[0] ??
    null
  );
}

export function getActorName(actor: WorkspaceUser) {
  for (const value of [actor.name, actor.handle]) {
    const label = value?.trim();
    if (label) {
      return label;
    }
  }

  return "Unknown user";
}

export function getActorPresenceLabel(actor: WorkspaceUser) {
  return getActorName(actor);
}

export function actorKey(
  actor: WorkspaceUser | { kind?: "agent" | "user"; id: string },
) {
  return `${actor.kind ?? "user"}:${actor.id}`;
}

export function actorForDiffLine(
  line: DiffLine,
  version: NoteHistoryVersion,
  actors: Map<string, WorkspaceUser>,
  fallbackActors: Array<WorkspaceUser>,
) {
  if (line.kind === "same") {
    return null;
  }

  if (!version.attribution) {
    return fallbackActors.length === 1 ? fallbackActors[0] : null;
  }

  const hunk = version.attribution.hunks.find((candidate) => {
    if (
      (line.kind === "added" || line.kind === "changed") &&
      line.afterLine !== null
    ) {
      return (
        line.afterLine >= candidate.afterStartLine &&
        line.afterLine < candidate.afterStartLine + candidate.afterLineCount
      );
    }

    if (
      (line.kind === "removed" || line.kind === "changed") &&
      line.beforeLine !== null
    ) {
      return (
        line.beforeLine >= candidate.beforeStartLine &&
        line.beforeLine < candidate.beforeStartLine + candidate.beforeLineCount
      );
    }

    return false;
  });

  if (hunk?.actor) {
    return actors.get(actorKey(hunk.actor)) ?? null;
  }

  return fallbackActors.length === 1 ? fallbackActors[0] : null;
}

export function formatActorList(
  actors: Array<WorkspaceUser>,
  options?: { compact?: boolean },
) {
  if (actors.length === 0) return "Unknown user";
  const names = actors.map(getActorName);
  if (options?.compact === false) return names.join(", ");
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;

  return `${names[0]} and ${names.length - 1} others`;
}

export function buildLineDiff(before: string, after: string): Array<DiffLine> {
  const beforeLines = splitLines(before);
  const afterLines = splitLines(after);
  const { changes } = lineChanges(beforeLines, afterLines);
  const lines: DiffLine[] = [];
  let left = 0;
  let right = 0;

  function unchanged(until: number) {
    while (left < until) {
      lines.push(createDiffLine("same", beforeLines[left], left, right));
      left++;
      right++;
    }
  }

  for (const change of changes) {
    unchanged(change.beforeStart);
    while (left < change.beforeEnd && right < change.afterEnd) {
      lines.push(createDiffLine(
        "changed", afterLines[right], left, right,
        buildInlineSegments(beforeLines[left], afterLines[right]),
      ));
      left++;
      right++;
    }
    while (left < change.beforeEnd) {
      lines.push(createDiffLine("removed", beforeLines[left], left, change.afterStart));
      left++;
    }
    while (right < change.afterEnd) {
      lines.push(createDiffLine("added", afterLines[right], left, right));
      right++;
    }
  }
  unchanged(beforeLines.length);
  return lines;
}

export function formatTimeAgo(value: string, now: number) {
  const time = Date.parse(value);
  if (Number.isNaN(time)) return value;

  const diff = Math.max(0, now - time);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diff < minute) return "Just now";
  if (diff < hour) {
    const minutes = Math.floor(diff / minute);
    return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  }
  if (diff < day) {
    const hours = Math.floor(diff / hour);
    return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  }

  const days = Math.floor(diff / day);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

function splitLines(value: string) {
  if (!value) return [];
  return value.split(/\r?\n/);
}

function createDiffLine(
  kind: DiffLine["kind"],
  value: string,
  beforeIndex: number,
  afterIndex: number,
  segments?: Array<DiffSegment>,
): DiffLine {
  return {
    afterLine: kind === "removed" ? null : afterIndex + 1,
    beforeLine: kind === "added" ? null : beforeIndex + 1,
    id: `${kind}-${beforeIndex}-${afterIndex}`,
    kind,
    segments,
    value,
  };
}

function buildInlineSegments(before: string, after: string): Array<DiffSegment> {
  if (before === after) {
    return [{ kind: "same", value: after }];
  }

  let start = 0;
  while (
    start < before.length &&
    start < after.length &&
    before[start] === after[start]
  ) {
    start += 1;
  }

  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (
    beforeEnd > start &&
    afterEnd > start &&
    before[beforeEnd - 1] === after[afterEnd - 1]
  ) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }

  const segments: Array<DiffSegment> = [];
  if (start > 0) {
    segments.push({ kind: "same", value: after.slice(0, start) });
  }
  if (beforeEnd > start) {
    segments.push({ kind: "removed", value: before.slice(start, beforeEnd) });
  }
  if (afterEnd > start) {
    segments.push({ kind: "added", value: after.slice(start, afterEnd) });
  }
  if (afterEnd < after.length) {
    segments.push({ kind: "same", value: after.slice(afterEnd) });
  }

  return segments.length > 0 ? segments : [{ kind: "same", value: after }];
}
