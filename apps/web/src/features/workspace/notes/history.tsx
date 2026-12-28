import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";

import { ReadFeedback } from "@/components/read-feedback";
import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarIcon,
  AvatarImage,
} from "@/components/ui/avatar";
import { Bot } from "@/components/icons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { Note, WorkspaceUser } from "@/lib/workspace/types";
import { colorForUser, colorLight } from "@/lib/collab/palette";
import { queryKeys } from "@/lib/query";
import { cn } from "@/lib/utils";
import { getUserFallback } from "@/lib/workspace/display";
import { loadNoteHistory } from "@/lib/workspace/api";
import {
  actorForDiffLine,
  actorKey,
  buildLineDiff,
  findPreviousItem,
  flattenHistory,
  formatActorList,
  formatHistoryDate,
  formatTimeAgo,
  getActorName,
  getActorPresenceLabel,
  type DiffLine,
  type DiffSegment,
} from "./history-model";

type HistoryDialogProps = {
  note: Note | null;
  open: boolean;
  selectedVersionId?: string | null;
  workspaceId: string | null;
  onOpenChange: (open: boolean) => void;
};

const MAX_AVATARS = 3;

function revealVersion(row: HTMLButtonElement | null) {
  if (!row) return;
  const frame = requestAnimationFrame(() => row.scrollIntoView({ block: "nearest" }));
  return () => cancelAnimationFrame(frame);
}

export function NoteHistoryDialog({
  note,
  open,
  selectedVersionId,
  workspaceId,
  onOpenChange,
}: HistoryDialogProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [minimumLoading, setMinimumLoading] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const minimumLoadingTimeoutRef = useRef<number | null>(null);
  const historyQuery = useQuery({
    enabled: open && Boolean(note && workspaceId),
    queryFn: async () =>
      (await loadNoteHistory(workspaceId ?? "", note?.id ?? "")).history,
    queryKey:
      workspaceId && note
        ? queryKeys.noteHistory(workspaceId, note.id)
        : ["noteHistory", null],
  });
  const versions = historyQuery.data ?? [];
  const loading = historyQuery.isPending;
  const showLoading = loading || minimumLoading;
  const items = useMemo(() => flattenHistory(versions), [versions]);
  const selectedItem =
    items.find((item) => item.id === selectedId) ?? items[0] ?? null;
  const previousItem = selectedItem
    ? findPreviousItem(items, selectedItem.version.number)
    : null;
  const diff = useMemo(
    () =>
      buildLineDiff(
        previousItem?.version.content ?? "",
        selectedItem?.version.content ?? "",
      ),
    [previousItem?.version.content, selectedItem?.version.content],
  );
  const actorById = useMemo(
    () => new Map((selectedItem?.actors ?? []).map((actor) => [actorKey(actor), actor])),
    [selectedItem?.actors],
  );

  useEffect(() => {
    if (!open) {
      return;
    }

    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(interval);
  }, [open]);

  useEffect(() => {
    if (!open || items.length === 0) {
      return;
    }

    if (selectedVersionId && items.some((item) => item.id === selectedVersionId)) {
      setSelectedId(selectedVersionId);
      return;
    }

    setSelectedId((current) =>
      current && items.some((item) => item.id === current)
        ? current
        : items[0].id,
    );
  }, [items, open, selectedVersionId]);

  useEffect(() => {
    if (!open) {
      if (minimumLoadingTimeoutRef.current !== null) {
        window.clearTimeout(minimumLoadingTimeoutRef.current);
        minimumLoadingTimeoutRef.current = null;
      }

      setMinimumLoading(false);
      return;
    }

    if (!loading || minimumLoadingTimeoutRef.current !== null) {
      return;
    }

    setMinimumLoading(true);
    minimumLoadingTimeoutRef.current = window.setTimeout(() => {
      setMinimumLoading(false);
      minimumLoadingTimeoutRef.current = null;
    }, 1000);
  }, [loading, open]);

  useEffect(() => {
    return () => {
      if (minimumLoadingTimeoutRef.current !== null) {
        window.clearTimeout(minimumLoadingTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="h-[min(780px,calc(100dvh-5rem))] w-[min(1180px,calc(100vw-4rem))] max-w-none grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:max-w-none">
        <DialogHeader className="border-b px-5 py-4">
          <DialogTitle>Updates</DialogTitle>
          <DialogDescription>
            Highlighted text shows attributed changes in the selected version.
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-h-0 grid-cols-[19rem_minmax(0,1fr)]">
          <aside className="min-h-0 border-r">
            <div className="scrollbar flex h-full flex-col gap-0.5 overflow-y-auto p-2">
              {showLoading ? (
                <HistoryListSkeleton />
              ) : null}
              {!showLoading && (
                <ReadFeedback query={historyQuery} emptyTitle={!items.length ? "No updates yet" : undefined} />
              )}
              {!showLoading && items.map((item) => (
                <button
                  className={cn(
                    "grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-md p-2 text-left text-sm text-subtle-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                    selectedItem?.id === item.id &&
                      "bg-sidebar-accent text-sidebar-accent-foreground",
                  )}
                  key={item.id}
                  aria-current={selectedItem?.id === item.id ? "true" : undefined}
                  ref={selectedItem?.id === item.id ? revealVersion : undefined}
                  onClick={() => setSelectedId(item.id)}
                  type="button"
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="truncate font-medium">
                            {formatTimeAgo(item.createdAt, now)}
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="right">
                          {formatHistoryDate(item.createdAt)}
                        </TooltipContent>
                      </Tooltip>
                      {item.current ? (
                        <span className="shrink-0 rounded-md bg-background/70 px-1.5 py-0.5 text-[11px] text-subtle-foreground">
                          Current
                        </span>
                      ) : null}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-subtle-foreground">
                      {item.actors.length > 0
                        ? `Updated by ${formatActorList(item.actors, { compact: false })}`
                        : item.current
                          ? "Current changes"
                          : "No attribution"}
                    </span>
                  </span>
                  {item.actors.length > 0 ? (
                    <HistoryAvatars actors={item.actors} />
                  ) : null}
                </button>
              ))}
            </div>
          </aside>
          <section className="min-h-0 overflow-hidden">
            {showLoading ? (
              <HistoryDiffSkeleton />
            ) : selectedItem ? (
              <div className="flex h-full min-h-0 flex-col">
                <div className="scrollbar min-h-0 flex-1 overflow-auto bg-muted/20 py-8 text-sm text-editor-content">
                  {diff.length > 0 ? (
                    diff.map((line) => {
                      const actor = actorForDiffLine(line, selectedItem.version, actorById, selectedItem.actors);
                      return <HistoryDiffLine actor={actor} key={line.id} line={line} />;
                    })
                  ) : (
                    <div className="flex h-24 items-center px-5 text-sm text-muted-foreground">
                      No content changes in this snapshot.
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex h-48 items-center justify-center text-sm text-muted-foreground">
                Select an update to view its diff.
              </div>
            )}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function HistoryListSkeleton() {
  const rows = [
    { title: "w-20", actor: "w-28" },
    { title: "w-24", actor: "w-36" },
    { title: "w-16", actor: "w-24" },
    { title: "w-28", actor: "w-32" },
    { title: "w-20", actor: "w-28" },
  ];

  return (
    <>
      {rows.map((row, index) => (
        <div
          className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-md p-2"
          key={index}
        >
          <div className="min-w-0 space-y-2">
            <div className="flex min-w-0 items-center gap-2">
              <Skeleton className={`h-4 ${row.title}`} />
              {index === 0 ? <Skeleton className="h-5 w-14" /> : null}
            </div>
            <Skeleton className={`h-3 ${row.actor}`} />
          </div>
          <div className="flex -space-x-2">
            <Skeleton className="size-6 rounded-full ring-2 ring-background" />
            {index % 2 === 0 ? (
              <Skeleton className="size-6 rounded-full ring-2 ring-background" />
            ) : null}
          </div>
        </div>
      ))}
    </>
  );
}

function HistoryDiffSkeleton() {
  const lines = [
    "w-7/12",
    "w-11/12",
    "w-9/12",
    "w-10/12",
    "w-5/12",
    "w-8/12",
    "w-11/12",
    "w-6/12",
    "w-9/12",
    "w-4/12",
  ];

  return (
    <div className="scrollbar h-full overflow-hidden bg-muted/20 py-6 font-mono text-sm">
      {lines.map((width, index) => (
        <div className="flex min-w-0 items-center gap-2 px-2 py-0.5" key={index}>
          <span className="w-4 shrink-0" />
          <Skeleton className={`h-4 ${width}`} />
        </div>
      ))}
    </div>
  );
}

function HistoryDiffLine({
  actor,
  line,
}: {
  actor: WorkspaceUser | null;
  line: DiffLine;
}) {
  const changed = line.kind !== "same";
  const color = actor ? colorForUser(actor.id) : "var(--muted-foreground)";
  const highlight = actor ? colorLight(color) : "color-mix(in oklab, var(--muted-foreground) 14%, transparent)";
  const style = {
    "--history-actor-color": color,
    "--history-actor-highlight": highlight,
  } as CSSProperties;

  return (
    <div
      className={cn(
        "min-w-0 px-8 py-0.5 leading-7",
        changed && "py-1",
      )}
      style={style}
    >
      <span className="font-mono whitespace-pre-wrap break-words">
        {line.segments ? (
          line.segments.map((segment, index) => (
            <HistoryDiffSegment actor={actor} key={index} segment={segment} />
          ))
        ) : changed ? (
          <HistoryDiffSegment
            actor={actor}
            segment={{
              kind: line.kind === "removed" ? "removed" : "added",
              value: line.value || " ",
            }}
          />
        ) : (
          line.value || " "
        )}
      </span>
    </div>
  );
}

function HistoryDiffSegment({
  actor,
  segment,
}: {
  actor: WorkspaceUser | null;
  segment: DiffSegment;
}) {
  if (segment.kind === "same") {
    return <span>{segment.value}</span>;
  }

  const content = (
    <span
      className={cn(
        "rounded-[2px] px-0.5 transition-colors",
        actor && "cursor-default group-hover:bg-[color-mix(in_oklab,var(--history-actor-color)_28%,transparent)]",
        segment.kind === "removed" &&
          "line-through decoration-[var(--history-actor-color)]",
      )}
      style={{
        backgroundColor: "var(--history-actor-highlight)",
        color: "var(--history-actor-color)",
      }}
    >
      {segment.value}
    </span>
  );

  if (!actor) {
    return content;
  }

  return (
    <span className="group relative inline-block">
      <span className="pointer-events-none absolute bottom-full left-0 z-200 mb-0 hidden -translate-y-px whitespace-nowrap rounded-t-xs rounded-br-xs bg-[var(--history-actor-color)] px-2 py-1 font-sans text-[11px] font-medium leading-none text-editor-presence-foreground group-hover:inline-flex">
        {getActorPresenceLabel(actor)}
      </span>
      {content}
    </span>
  );
}

function HistoryAvatars({ actors }: { actors: Array<WorkspaceUser> }) {
  const visibleActors = actors.slice(0, MAX_AVATARS);
  const hiddenCount = Math.max(0, actors.length - visibleActors.length);
  const actorList = formatActorList(actors, { compact: false });

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <AvatarGroup aria-label={actorList} className="shrink-0">
          {visibleActors.map((actor, index) => (
            <Avatar
              aria-label={getActorName(actor)}
              key={actor.id ?? `${actor.email ?? actor.name}-${index}`}
              seed={actor.id ?? actor.email}
              size="sm"
            >
              {actor.kind === "agent" ? (
                <AvatarIcon>
                  <Bot />
                </AvatarIcon>
              ) : actor.image ? (
                <AvatarImage
                  alt={getActorName(actor)}
                  src={actor.image}
                />
              ) : (
                <AvatarFallback>
                  {getUserFallback(actor)}
                </AvatarFallback>
              )}
            </Avatar>
          ))}
          {hiddenCount > 0 ? (
            <AvatarGroupCount className="text-[11px]">
              +{hiddenCount}
            </AvatarGroupCount>
          ) : null}
        </AvatarGroup>
      </TooltipTrigger>
      <TooltipContent
        className="max-w-72 whitespace-normal break-words"
        side="bottom"
      >
        {actorList}
      </TooltipContent>
    </Tooltip>
  );
}
