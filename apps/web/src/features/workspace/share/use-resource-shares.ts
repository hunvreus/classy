import { skipToken, useQuery } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query";
import { listResourceShares, type ShareResourceType } from "@/lib/shares/api";

type ShareResource = {
  workspaceId: string;
  resourceType: ShareResourceType;
  resourceId: string;
};

export function useResourceShares(target: ShareResource | null) {
  return useQuery({
    queryKey: target
      ? queryKeys.share(target.workspaceId, target.resourceType, target.resourceId)
      : ["share", null],
    queryFn: target
      ? () => listResourceShares(target.workspaceId, target.resourceType, target.resourceId)
      : skipToken,
  });
}
