import { ChevronRight, Ellipsis } from "@/components/icons";
import { useState, type ComponentProps, type ReactNode } from "react";

import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarMenuAction } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

export function ResourceActionsMenu({
  children,
  label,
}: {
  children: ReactNode;
  label: string;
}) {
  // Mount the full menu on first interaction. Keyboard focus must land on
  // the Radix trigger before it receives the key that opens the menu.
  const [activation, setActivation] = useState<"focus" | "open" | null>(null);
  const button = (
    <SidebarMenuAction
      aria-label={label}
      className="top-0 right-0 h-8 w-8 md:h-7.5 text-muted-foreground opacity-100 transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:opacity-100 peer-hover/menu-button:text-muted-foreground peer-data-[size=default]/menu-button:top-0 peer-data-[size=lg]/menu-button:top-0 peer-data-[size=sm]/menu-button:top-0 aria-expanded:text-foreground aria-expanded:opacity-100 md:opacity-0 md:group-hover/resource-row:opacity-100 md:group-hover/resource-row:text-muted-foreground [&>svg]:text-muted-foreground [&>svg]:transition-colors hover:[&>svg]:text-foreground focus-visible:[&>svg]:text-foreground aria-expanded:[&>svg]:text-foreground"
      draggable={false}
      type="button"
      autoFocus={activation === "focus"}
      onFocus={() => { if (!activation) setActivation("focus"); }}
      onClick={(event) => {
        event.stopPropagation();
        if (!activation && !event.ctrlKey) setActivation("open");
      }}
      onDragStart={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        event.stopPropagation();
        if (!activation && event.button === 0 && !event.ctrlKey) {
          event.preventDefault();
          setActivation("open");
        }
      }}
      {...(!activation && { "aria-haspopup": "menu", "aria-expanded": false })}
    >
      <Ellipsis />
    </SidebarMenuAction>
  );
  if (!activation) return button;

  return (
    <DropdownMenu modal={false} defaultOpen={activation === "open"}>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      {children}
    </DropdownMenu>
  );
}

export function ResourceRow({ children, className, ...props }: ComponentProps<"div">) {
  return <div className={cn("group/resource-row relative w-full min-w-0", className)} {...props}>{children}</div>;
}

export function Label({ icon, name }: { icon: ReactNode; name: string }) {
  return (
    <>
      {icon}
      <span>{name}</span>
    </>
  );
}

export function Chevron({ open }: { open: boolean }) {
  return <ChevronRight className={cn("size-3.5 shrink-0 motion-safe:transition-transform", open && "rotate-90")} />;
}

export function rowClass(nested: boolean) {
  return nested
    ? "flex h-8 w-full min-w-0 md:h-7.5 items-center gap-2 overflow-hidden rounded-md pl-2 pr-0 text-left text-sm"
    : "peer/menu-button group/menu-button flex h-8 w-full min-w-0 md:h-7.5 items-center gap-2 overflow-hidden rounded-md p-2 text-left text-sm";
}
