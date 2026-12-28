import * as React from "react";
import { Avatar as AvatarPrimitive } from "radix-ui";

import { getAvatarColor } from "@/lib/avatars/color";
import { cn } from "@/lib/utils";

type AvatarSize = "xxs" | "xs" | "sm" | "default" | "md" | "lg";
type AvatarShape = "round" | "square";
type AvatarTone =
  | "default"
  | "muted"
  | "sky"
  | "emerald"
  | "amber"
  | "rose"
  | "violet"
  | "slate";

const AvatarColorContext = React.createContext<ReturnType<typeof getAvatarColor> | null>(null);

function Avatar({
  className,
  seed,
  size = "default",
  shape = "round",
  tone = "default",
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Root> & {
  seed?: string | null;
  size?: AvatarSize;
  shape?: AvatarShape;
  tone?: AvatarTone;
}) {
  const color = seed?.trim() ? getAvatarColor(seed) : null;

  return (
    <AvatarColorContext.Provider value={color}>
      <AvatarPrimitive.Root
        data-slot="avatar"
        data-size={size}
        data-shape={shape}
        data-tone={tone}
        className={cn(
          "group/avatar relative flex shrink-0 select-none",
          "data-[size=xxs]:size-4 data-[size=xs]:size-5 data-[size=sm]:size-6 data-[size=default]:size-8 data-[size=md]:size-9 data-[size=lg]:size-10",
          "data-[shape=round]:rounded-full data-[shape=square]:rounded-sm data-[shape=square][data-size=xxs]:rounded-[4px] data-[shape=square][data-size=xs]:rounded-[5px] data-[shape=square][data-size=sm]:rounded-[6px] data-[shape=square][data-size=default]:rounded-md data-[shape=square][data-size=md]:rounded-md data-[shape=square][data-size=lg]:rounded-lg",
          "after:absolute after:inset-0 after:border after:border-foreground/8 after:mix-blend-darken dark:after:border-white/8 dark:after:mix-blend-lighten",
          "data-[shape=round]:after:rounded-full data-[shape=square]:after:rounded-sm data-[shape=square][data-size=xxs]:after:rounded-[4px] data-[shape=square][data-size=xs]:after:rounded-[5px] data-[shape=square][data-size=sm]:after:rounded-[6px] data-[shape=square][data-size=default]:after:rounded-md data-[shape=square][data-size=md]:after:rounded-md data-[shape=square][data-size=lg]:after:rounded-lg",
          className,
        )}
        {...props}
      />
    </AvatarColorContext.Provider>
  );
}

function AvatarImage({
  className,
  referrerPolicy = "no-referrer",
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Image>) {
  return (
    <AvatarPrimitive.Image
      data-slot="avatar-image"
      className={cn(
        "aspect-square size-full rounded-[inherit] object-cover",
        className,
      )}
      referrerPolicy={referrerPolicy}
      {...props}
    />
  );
}

function AvatarFallback({
  className,
  children,
  style,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Fallback>) {
  const colors = React.use(AvatarColorContext);

  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      className={cn(
        "flex size-full items-center justify-center",
        "group-data-[tone=default]/avatar:bg-muted group-data-[tone=default]/avatar:text-muted-foreground",
        "group-data-[tone=muted]/avatar:bg-muted group-data-[tone=muted]/avatar:text-muted-foreground",
        "group-data-[tone=sky]/avatar:bg-sky-100 group-data-[tone=sky]/avatar:text-sky-700 dark:group-data-[tone=sky]/avatar:bg-sky-950 dark:group-data-[tone=sky]/avatar:text-sky-300",
        "group-data-[tone=emerald]/avatar:bg-emerald-100 group-data-[tone=emerald]/avatar:text-emerald-700 dark:group-data-[tone=emerald]/avatar:bg-emerald-950 dark:group-data-[tone=emerald]/avatar:text-emerald-300",
        "group-data-[tone=amber]/avatar:bg-amber-100 group-data-[tone=amber]/avatar:text-amber-700 dark:group-data-[tone=amber]/avatar:bg-amber-950 dark:group-data-[tone=amber]/avatar:text-amber-300",
        "group-data-[tone=rose]/avatar:bg-rose-100 group-data-[tone=rose]/avatar:text-rose-700 dark:group-data-[tone=rose]/avatar:bg-rose-950 dark:group-data-[tone=rose]/avatar:text-rose-300",
        "group-data-[tone=violet]/avatar:bg-violet-100 group-data-[tone=violet]/avatar:text-violet-700 dark:group-data-[tone=violet]/avatar:bg-violet-950 dark:group-data-[tone=violet]/avatar:text-violet-300",
        "group-data-[tone=slate]/avatar:bg-slate-100 group-data-[tone=slate]/avatar:text-slate-700 dark:group-data-[tone=slate]/avatar:bg-slate-900 dark:group-data-[tone=slate]/avatar:text-slate-300",
        "rounded-[inherit]",
        "group-data-[size=xxs]/avatar:text-[9px] group-data-[size=xs]/avatar:text-[10px] group-data-[size=sm]/avatar:text-xs group-data-[size=default]/avatar:text-sm group-data-[size=md]/avatar:text-sm group-data-[size=lg]/avatar:text-base",
        colors && "font-medium",
        className,
      )}
      style={colors ? { ...style, ...colors } : style}
      {...props}
    >
      {children}
    </AvatarPrimitive.Fallback>
  );
}

function AvatarIcon({
  className,
  children,
  style,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Fallback>) {
  const colors = React.use(AvatarColorContext);

  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-icon"
      className={cn(
        "flex size-full items-center justify-center rounded-[inherit]",
        "group-data-[tone=default]/avatar:bg-muted group-data-[tone=default]/avatar:text-muted-foreground",
        "group-data-[tone=muted]/avatar:bg-muted group-data-[tone=muted]/avatar:text-muted-foreground",
        "group-data-[tone=sky]/avatar:bg-sky-100 group-data-[tone=sky]/avatar:text-sky-700 dark:group-data-[tone=sky]/avatar:bg-sky-950 dark:group-data-[tone=sky]/avatar:text-sky-300",
        "group-data-[tone=emerald]/avatar:bg-emerald-100 group-data-[tone=emerald]/avatar:text-emerald-700 dark:group-data-[tone=emerald]/avatar:bg-emerald-950 dark:group-data-[tone=emerald]/avatar:text-emerald-300",
        "group-data-[tone=amber]/avatar:bg-amber-100 group-data-[tone=amber]/avatar:text-amber-700 dark:group-data-[tone=amber]/avatar:bg-amber-950 dark:group-data-[tone=amber]/avatar:text-amber-300",
        "group-data-[tone=rose]/avatar:bg-rose-100 group-data-[tone=rose]/avatar:text-rose-700 dark:group-data-[tone=rose]/avatar:bg-rose-950 dark:group-data-[tone=rose]/avatar:text-rose-300",
        "group-data-[tone=violet]/avatar:bg-violet-100 group-data-[tone=violet]/avatar:text-violet-700 dark:group-data-[tone=violet]/avatar:bg-violet-950 dark:group-data-[tone=violet]/avatar:text-violet-300",
        "group-data-[tone=slate]/avatar:bg-slate-100 group-data-[tone=slate]/avatar:text-slate-700 dark:group-data-[tone=slate]/avatar:bg-slate-900 dark:group-data-[tone=slate]/avatar:text-slate-300",
        "group-data-[size=xxs]/avatar:[&_svg]:size-2 group-data-[size=xs]/avatar:[&_svg]:size-2.5 group-data-[size=sm]/avatar:[&_svg]:size-3.5 group-data-[size=default]/avatar:[&_svg]:size-4 group-data-[size=md]/avatar:[&_svg]:size-4 group-data-[size=lg]/avatar:[&_svg]:size-5",
        "[&_svg]:shrink-0",
        className,
      )}
      style={colors ? { ...style, ...colors } : style}
      {...props}
    >
      {children}
    </AvatarPrimitive.Fallback>
  );
}

function AvatarBadge({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="avatar-badge"
      className={cn(
        "absolute right-0 bottom-0 z-10 inline-flex items-center justify-center rounded-full bg-primary text-primary-foreground bg-blend-color ring-2 ring-background select-none",
        "group-data-[size=xxs]/avatar:size-1.5 group-data-[size=xxs]/avatar:[&>svg]:hidden",
        "group-data-[size=xs]/avatar:size-2 group-data-[size=xs]/avatar:[&>svg]:hidden",
        "group-data-[size=sm]/avatar:size-2 group-data-[size=sm]/avatar:[&>svg]:hidden",
        "group-data-[size=default]/avatar:size-2.5 group-data-[size=default]/avatar:[&>svg]:size-2",
        "group-data-[size=md]/avatar:size-2.5 group-data-[size=md]/avatar:[&>svg]:size-2",
        "group-data-[size=lg]/avatar:size-3 group-data-[size=lg]/avatar:[&>svg]:size-2",
        className,
      )}
      {...props}
    />
  );
}

function AvatarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="avatar-group"
      className={cn(
        "group/avatar-group flex -space-x-2 *:data-[slot=avatar]:ring-2 *:data-[slot=avatar]:ring-background",
        className,
      )}
      {...props}
    />
  );
}

function AvatarGroupCount({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="avatar-group-count"
      className={cn(
        "relative flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-sm text-muted-foreground ring-2 ring-background",
        "group-has-data-[size=lg]/avatar-group:size-10 group-has-data-[size=md]/avatar-group:size-9 group-has-data-[size=sm]/avatar-group:size-6 group-has-data-[size=xs]/avatar-group:size-5 group-has-data-[size=xxs]/avatar-group:size-4",
        "[&>svg]:size-4 group-has-data-[size=lg]/avatar-group:[&>svg]:size-5 group-has-data-[size=md]/avatar-group:[&>svg]:size-4 group-has-data-[size=sm]/avatar-group:[&>svg]:size-3 group-has-data-[size=xs]/avatar-group:[&>svg]:size-2.5 group-has-data-[size=xxs]/avatar-group:[&>svg]:size-2",
        className,
      )}
      {...props}
    />
  );
}

export {
  Avatar,
  AvatarImage,
  AvatarFallback,
  AvatarIcon,
  AvatarGroup,
  AvatarGroupCount,
  AvatarBadge,
};
