import { AccessButton } from "./access-button";
import {
  Copy,
  Internet,
  Loader2,
  User,
  X,
} from "@/components/icons";

import {
  Avatar,
  AvatarFallback,
  AvatarIcon,
  AvatarImage,
} from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type {
  PublicShareAccessLevel,
  ResourceSharesView,
  ShareAccessLevel,
} from "@/lib/shares/api";
import { getWorkspaceFallback } from "@/lib/workspace/display";
import {
  ACCESS_LABEL,
  ACCESS_LEVELS,
  GENERAL_ACCESS_LEVELS,
  type ShareAction,
} from "@/features/workspace/share/share-model";

type GeneralAccessSectionProps = {
  view: ResourceSharesView;
  saving: boolean;
  onGeneralAccessChange: (next: PublicShareAccessLevel) => void;
};

export function GeneralAccessSection({
  view,
  saving,
  onGeneralAccessChange,
}: GeneralAccessSectionProps) {
  return (
    <div className="space-y-2">
      <div className="flex h-8 items-center gap-2">
        <Avatar
          seed={view.workspace.id}
          shape="square"
          size="sm"
          tone="muted"
        >
          <AvatarImage
            alt={view.workspace.name}
            src={view.workspace.image ?? undefined}
          />
          <AvatarFallback>
            {getWorkspaceFallback(view.workspace.name)}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1 truncate text-sm">
          {`Anyone in "${view.workspace.name}"`}
        </div>
        <AccessButton disabled>Full access</AccessButton>
      </div>

      <div className="flex h-8 items-center gap-2">
        <Avatar size="sm" tone="muted">
          <AvatarIcon>
            <Internet />
          </AvatarIcon>
        </Avatar>
        <p className="flex-1 text-sm">Anyone with the link</p>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <AccessButton disabled={saving}>{ACCESS_LABEL[view.publicAccess]}</AccessButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuRadioGroup value={view.publicAccess}>
              <DropdownMenuRadioItem
                onSelect={() =>
                  onGeneralAccessChange(GENERAL_ACCESS_LEVELS[0]!.value)
                }
                value={GENERAL_ACCESS_LEVELS[0]!.value}
              >
                {GENERAL_ACCESS_LEVELS[0]!.label}
              </DropdownMenuRadioItem>
              <DropdownMenuSeparator />
              {GENERAL_ACCESS_LEVELS.slice(1).map((item) => (
                <DropdownMenuRadioItem
                  key={item.value}
                  onSelect={() => onGeneralAccessChange(item.value)}
                  value={item.value}
                >
                  {item.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

type ShareDialogFooterActionsProps = {
  accessLevel: ShareAccessLevel;
  activeAction: ShareAction;
  canCopyLink: boolean;
  canSubmit: boolean;
  inviteError: string | null;
  inviteInput: string;
  inviteSaving: boolean;
  saving: boolean;
  onAccessLevelChange: (value: ShareAccessLevel) => void;
  onCancelInvite: () => void;
  onCopyLink: () => void;
  onInviteInputChange: (value: string) => void;
  onOpenShareAction: (action: Exclude<ShareAction, null>) => void;
  onSubmitInvite: () => void;
};

export function ShareDialogFooterActions({
  accessLevel,
  activeAction,
  canCopyLink,
  canSubmit,
  inviteError,
  inviteInput,
  inviteSaving,
  saving,
  onAccessLevelChange,
  onCancelInvite,
  onCopyLink,
  onInviteInputChange,
  onOpenShareAction,
  onSubmitInvite,
}: ShareDialogFooterActionsProps) {
  if (activeAction === null) {
    return (
      <>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            disabled={saving}
            onClick={() => onOpenShareAction("invite")}
            type="button"
            variant="outline"
          >
            <User data-icon="inline-start" className="size-4" />
            Invite by email
          </Button>
        </div>
        <Button
          disabled={!canCopyLink}
          onClick={onCopyLink}
          type="button"
          variant="outline"
        >
          <Copy data-icon="inline-start" className="size-4" />
          Copy link
        </Button>
      </>
    );
  }

  if (activeAction === "invite") {
    return (
      <div className="w-full space-y-2">
        <form
          className="flex w-full items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canSubmit) {
              return;
            }
            onSubmitInvite();
          }}
        >
          <div className="flex min-w-0 flex-1 items-stretch">
            <Input
              className="rounded-r-none focus-visible:z-10"
              disabled={inviteSaving}
              onChange={(event) => onInviteInputChange(event.target.value)}
              placeholder="john@example.com, claire@example.com"
              value={inviteInput}
            />
            <Select
              disabled={inviteSaving}
              onValueChange={(value) =>
                onAccessLevelChange(value as ShareAccessLevel)
              }
              value={accessLevel}
            >
              <SelectTrigger className="-ml-px w-auto shrink-0 rounded-l-none px-3 focus-visible:z-10">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {ACCESS_LEVELS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>

          <Button disabled={!canSubmit} type="submit">
            {inviteSaving ? <Loader2 data-icon="inline-start" className="size-4 animate-spin" /> : null}
            Send
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                aria-label="Cancel"
                disabled={inviteSaving}
                className="text-muted-foreground"
                onClick={onCancelInvite}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <X className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">Cancel</TooltipContent>
          </Tooltip>
        </form>
        {inviteError ? (
          <p className="text-xs text-destructive">{inviteError}</p>
        ) : null}
      </div>
    );
  }


  return null;
}
