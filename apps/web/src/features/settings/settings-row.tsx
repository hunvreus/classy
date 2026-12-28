import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

type SettingsRowProps = {
  children: ReactNode;
  className?: string;
  controlClassName?: string;
  label: ReactNode;
};

export function SettingsRow({
  children,
  className,
  controlClassName,
  label,
}: SettingsRowProps) {
  return (
    <div
      className={cn(
        "grid gap-3 p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:items-center",
        className,
      )}
    >
      <div className="min-w-0 space-y-1">{label}</div>
      <div className={cn("min-w-0", controlClassName)}>{children}</div>
    </div>
  );
}
