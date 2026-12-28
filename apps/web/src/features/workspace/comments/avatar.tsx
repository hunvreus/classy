import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import type { WorkspaceUser } from "@/lib/workspace/types";
import { cn } from "@/lib/utils";
import { userFallback, userLabel } from "@/features/workspace/comments/utils";

type CommentAvatarProps = {
  className?: string;
  user: WorkspaceUser;
};

export function CommentAvatar({ className, user }: CommentAvatarProps) {
  const label = userLabel(user);

  return (
    <Avatar
      className={cn("size-7!", className)}
      seed={user.id}
      title={label}
    >
      {user.image ? (
        <AvatarImage alt={label} className="block" src={user.image} />
      ) : null}
      <AvatarFallback>{userFallback(user)}</AvatarFallback>
    </Avatar>
  );
}
