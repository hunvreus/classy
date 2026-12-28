import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";

export function DetailsGroupLabel({
  children,
  count,
}: {
  children: ReactNode;
  count?: number;
}) {
  return (
    <div className="flex items-center justify-between gap-2 px-2 py-1 text-xs text-muted-foreground">
      <span className="min-w-0 truncate">{children}</span>
      {typeof count === "number" ? (
        <Badge className="h-4 min-w-4 px-1 text-[10px] text-muted-foreground" variant="secondary">
          {count}
        </Badge>
      ) : null}
    </div>
  );
}
