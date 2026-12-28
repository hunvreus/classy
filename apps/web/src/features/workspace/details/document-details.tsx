import { useState, type CSSProperties, type ReactNode } from "react";
import { Activity, DocumentLink, Info, MessageSquareText, TableOfContents, X } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Sidebar, SidebarContent, SidebarHeader, SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const tabs = [
  { id: "contents", label: "Table of contents", icon: TableOfContents },
  { id: "details", label: "File details", icon: Info },
  { id: "refs", label: "Links", icon: DocumentLink },
  { id: "backlinks", label: "Backlinks", icon: DocumentLink },
  { id: "activity", label: "Activity", icon: Activity },
  { id: "comments", label: "Comments", icon: MessageSquareText },
] as const;

export type DocumentTab = typeof tabs[number]["id"];
export type DocumentTabs = { details: ReactNode } & Partial<Record<DocumentTab, ReactNode>>;

type DetailsControls = {
  open: boolean;
  openMobile: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenMobileChange: (open: boolean) => void;
};

function DetailsTabs({ pages, active, onChange }: {
  pages: DocumentTabs;
  active: DocumentTab;
  onChange: (tab: DocumentTab) => void;
}) {
  const available = tabs.filter(({ id }) => pages[id] != null);
  const index = available.findIndex((tab) => tab.id === active);
  return (
    <div className="relative isolate flex gap-1">
      {index >= 0 && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -z-10 size-7 rounded-md border bg-muted transition-transform duration-150 ease-out motion-reduce:transition-none"
          style={{ transform: `translateX(calc(${index} * (100% + var(--spacing))))` }}
        />
      )}
      {available.map(({ id, label, icon: Icon }) => (
        <DetailsTabButton key={id} active={id === active} label={label} onClick={() => onChange(id)}>
          <Icon />
        </DetailsTabButton>
      ))}
    </div>
  );
}

export function DetailsSidebar({
  open,
  openMobile,
  onOpenChange,
  onOpenMobileChange,
  pages,
  tab,
  onTabChange,
}: DetailsControls & { pages: DocumentTabs; tab: DocumentTab; onTabChange: (tab: DocumentTab) => void }) {
  const [contentScrolled, setContentScrolled] = useState(false);
  const active = pages[tab] == null ? "details" : tab;

  return (
    <SidebarProvider
      className="h-full min-h-0 w-auto flex-none"
      open={open}
      onOpenChange={onOpenChange}
      openMobile={openMobile}
      onOpenMobileChange={onOpenMobileChange}
      persist={false}
      style={{ "--sidebar-width": "18rem" } as CSSProperties}
    >
      <Sidebar side="right" className="absolute left-0 h-full">
        <SidebarHeader>
          <div className="flex items-center gap-1">
            <DetailsTabs pages={pages} active={active} onChange={onTabChange} />
            <DetailsCloseButton
              onCloseDesktop={() => onOpenChange(false)}
              onCloseMobile={() => onOpenMobileChange(false)}
            />
          </div>
        </SidebarHeader>
        <SidebarContent
          className={cn(
            "gap-0 border-t border-transparent",
            contentScrolled && "border-sidebar-border",
          )}
          onScroll={(event) => {
            setContentScrolled(event.currentTarget.scrollTop > 0);
          }}
        >
          {pages[active]}
        </SidebarContent>
      </Sidebar>
    </SidebarProvider>
  );
}

function DetailsCloseButton({
  onCloseDesktop,
  onCloseMobile,
}: {
  onCloseDesktop: () => void;
  onCloseMobile: () => void;
}) {
  const { isMobile } = useSidebar();

  return (
    <Button
      aria-label="Close details panel"
      className="ml-auto text-muted-foreground hover:text-foreground"
      onClick={() => {
        if (isMobile) {
          onCloseMobile();
          return;
        }

        onCloseDesktop();
      }}
      size="icon-sm"
      type="button"
      variant="ghost"
    >
      <X />
    </Button>
  );
}

function DetailsTabButton({
  active,
  children,
  label,
  onClick,
}: {
  active: boolean;
  children: ReactNode;
  label: string;
  onClick: () => void;
}) {
  const { isMobile } = useSidebar();
  const button = (
    <Button
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "text-muted-foreground hover:text-foreground",
        active && "text-foreground",
      )}
      onClick={onClick}
      size="icon-sm"
      type="button"
      variant="ghost"
    >
      {children}
    </Button>
  );
  // A mobile sheet focuses its first tab on open. Escape should dismiss the sheet.
  if (isMobile) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
