import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { TrashItem } from "@/lib/workspace/types";

type WorkspaceDialogsProps = {
  permanentDeleteTarget: TrashItem | null;
  onClosePermanentDelete: () => void;
  onDeletePermanently: (target: TrashItem) => void;
};

/**
 * Renders workspace irreversible-action confirmations.
 * Side effects: delegates confirmed permanent delete operations to the caller.
 */
export function WorkspaceDialogs({
  permanentDeleteTarget,
  onClosePermanentDelete,
  onDeletePermanently,
}: WorkspaceDialogsProps) {
  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (!open) {
          onClosePermanentDelete();
        }
      }}
      open={Boolean(permanentDeleteTarget)}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {permanentDeleteTarget
              ? `Delete "${permanentDeleteTarget.name}" permanently?`
              : "Delete permanently?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            This will remove the item from trash and permanently delete it. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel variant="ghost">Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (permanentDeleteTarget) {
                onDeletePermanently(permanentDeleteTarget);
              }
              onClosePermanentDelete();
            }}
            variant="destructive"
          >
            Delete permanently
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
