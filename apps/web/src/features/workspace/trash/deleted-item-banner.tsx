import { Trash2, Undo2 } from "@/components/icons";

import { Button } from "@/components/ui/button";
type DeletedItem = { deletedAt: string | null; deletedByName?: string | null };

type DeletedItemBannerProps = {
  item: DeletedItem;
  onDeletePermanently?: () => void;
  onRestore: () => void;
};

export function DeletedItemBanner({
  item,
  onDeletePermanently,
  onRestore,
}: DeletedItemBannerProps) {
  return (
    <div className="flex h-12 items-center justify-between gap-3 bg-muted px-3 text-sm text-muted-foreground">
      <p className="hidden min-w-0 truncate sm:block">
        {deletedItemMessage(item)}
      </p>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Button onClick={onRestore} size="sm" type="button" variant="outline">
          <Undo2 data-icon="inline-start" />
          Restore
        </Button>
        {onDeletePermanently && <><Button
          onClick={onDeletePermanently}
          size="sm"
          type="button"
          variant="destructive"
        >
          <Trash2 data-icon="inline-start" />
          Delete
        </Button></>}
      </div>
    </div>
  );
}

function deletedItemMessage(item: DeletedItem) {
  const actor = item.deletedByName ? ` by ${item.deletedByName}` : "";
  const deleted = item.deletedAt
    ? formatRelativeTime(Date.parse(item.deletedAt))
    : "recently";
  const retention = item.deletedAt
    ? formatRetentionDays(Date.parse(item.deletedAt), 30)
    : 30;
  return `Deleted${actor} ${deleted}. It will be permanently deleted in ${retention} days.`;
}

function formatRelativeTime(timestamp: number) {
  if (Number.isNaN(timestamp)) {
    return "recently";
  }

  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  const days = Math.floor(seconds / 86_400);

  if (days >= 7) {
    const weeks = Math.floor(days / 7);
    return weeks === 1 ? "1 week ago" : `${weeks} weeks ago`;
  }

  if (days >= 1) {
    return days === 1 ? "1 day ago" : `${days} days ago`;
  }

  const hours = Math.floor(seconds / 3600);
  if (hours >= 1) {
    return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  }

  const minutes = Math.floor(seconds / 60);
  return minutes <= 1 ? "just now" : `${minutes} minutes ago`;
}

function formatRetentionDays(timestamp: number, retentionDays: number) {
  if (Number.isNaN(timestamp)) {
    return retentionDays;
  }

  const expiresAt = timestamp + retentionDays * 86_400_000;
  return Math.max(0, Math.ceil((expiresAt - Date.now()) / 86_400_000));
}
