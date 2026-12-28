import type { ComponentProps } from "react";
import { ChevronsUpDown } from "@/components/icons";
import { Button } from "@/components/ui/button";

export function AccessButton({ children, ...props }: ComponentProps<"button">) {
  return (
    <Button
      size="sm"
      variant="ghost"
      className="pr-2 hover:bg-accent focus-visible:bg-accent aria-expanded:bg-accent dark:hover:bg-accent"
      {...props}
    >
      {children}
      <ChevronsUpDown data-icon="inline-end" className="size-3.5 text-subtle-foreground" />
    </Button>
  );
}
