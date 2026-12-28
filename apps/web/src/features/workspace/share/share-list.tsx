import { AccessButton } from "./access-button";
import { ChevronsUpDown } from "@/components/icons";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { getUserFallback } from "@/lib/workspace/display";
import type { ShareAccessLevel } from "@/lib/shares/api";
import {
  ACCESS_LABEL,
  ACCESS_LEVELS,
  type ShareEntry,
} from "@/features/workspace/share/share-model";

type ShareListProps = {
  entries: Array<ShareEntry>;
  saving: boolean;
  ignoredCount: number;
  showIgnored: boolean;
  onAccessLevelChange: (
    entry: Pick<ShareEntry, "id" | "kind">,
    accessLevel: ShareAccessLevel,
  ) => void;
  onRemove: (entry: { kind: "share" | "invite"; id: string }) => void;
  onShowIgnored: () => void;
};

export function ShareList({
  entries,
  saving,
  ignoredCount,
  showIgnored,
  onAccessLevelChange,
  onRemove,
  onShowIgnored,
}: ShareListProps) {
  if (entries.length === 0 && ignoredCount === 0) {
    return null;
  }

  return (
    <div className="space-y-2 border-b pb-3">
      {entries.map((entry) => {
        const ignored = entry.kind === "share" && entry.ignored;

        return (
          <div
            className="flex h-8 items-center gap-2"
            key={`${entry.kind}:${entry.id}`}
          >
            <Avatar
              className={ignored ? "opacity-50" : undefined}
              seed={entry.kind === "invite" ? entry.email : entry.id}
              size="sm"
              tone="muted"
            >
              <AvatarImage
                alt={entry.name}
                src={entry.image ?? undefined}
              />
              <AvatarFallback>
                {getUserFallback({
                  email: entry.email,
                  handle: entry.kind === "share" ? entry.handle : null,
                  name: entry.name,
                })}
              </AvatarFallback>
            </Avatar>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Tooltip>
                <TooltipTrigger asChild>
                  <div
                    className={`min-w-0 truncate text-sm${ignored ? " text-muted-foreground" : ""}`}
                  >
                    {entry.name && entry.name !== entry.email
                      ? entry.name
                      : entry.email}
                  </div>
                </TooltipTrigger>
                <TooltipContent side="top">{entry.email}</TooltipContent>
              </Tooltip>
            </div>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <AccessButton disabled={saving}>{ACCESS_LABEL[entry.accessLevel]}</AccessButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                {ignored ? (
                  <DropdownMenuLabel className="whitespace-normal text-xs font-normal text-muted-foreground">
                    Workspace access stays in effect if you remove this share.
                  </DropdownMenuLabel>
                ) : (
                  <DropdownMenuRadioGroup value={entry.accessLevel}>
                    {ACCESS_LEVELS.map((item) => (
                      <DropdownMenuRadioItem
                        key={item.value}
                        onSelect={() =>
                          onAccessLevelChange(
                            {
                              id: entry.id,
                              kind: entry.kind,
                            },
                            item.value,
                          )
                        }
                        value={item.value}
                      >
                        {item.label}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => onRemove(entry)}
                  variant="destructive"
                >
                  Remove
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        );
      })}
      {ignoredCount > 0 && !showIgnored ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              className="flex h-8 items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
              onClick={onShowIgnored}
              type="button"
            >
              <span className="flex size-6 items-center justify-center">
                <ChevronsUpDown className="size-4" />
              </span>
              <span>Show ignored ({ignoredCount})</span>
            </button>
          </TooltipTrigger>
          <TooltipContent side="top">
            Ignored shares are inactive because those users already have
            workspace access.
          </TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
}
