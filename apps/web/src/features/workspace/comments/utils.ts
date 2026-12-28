import type { CommentMessage, WorkspaceUser } from "@/lib/workspace/types";
import { getUserFallback, getUserLabel } from "@/lib/workspace/display";

export function userLabel(user: WorkspaceUser, fallback = user.id) {
  return getUserLabel(user, fallback);
}

export function userFallback(user: WorkspaceUser) {
  return getUserFallback(user);
}

export function commentPreview(value: string | undefined) {
  return value?.replace(/\s+/g, " ").trim() ?? "";
}

export function commentEdited(message: CommentMessage) {
  const created = new Date(message.createdAt).getTime();
  const updated = new Date(message.updatedAt).getTime();
  return (
    Number.isFinite(created) &&
    Number.isFinite(updated) &&
    updated - created > 1000
  );
}

export function timeAgo(value: string) {
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) {
    return "";
  }

  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}
