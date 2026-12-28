"use client";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Spinner,
} from "@repo/ui";
import { useActionTransition } from "@/hooks/use-action-transition";

interface DeleteDialogProps {
  title: string;
  description: string;
  action: string;
  onDelete: () => Promise<void>;
  onClose: () => void;
}

export function DeleteDialog({ title, description, action, onDelete, onClose }: DeleteDialogProps) {
  const [deleting, startDeleting] = useActionTransition();
  return (
    <AlertDialog open onOpenChange={(open) => !open && !deleting && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="[overflow-wrap:anywhere]">{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting} className="h-11 md:h-9">
            Cancel
          </AlertDialogCancel>
          {/* No AlertDialogAction: that closes the window before the answer is there. */}
          <Button
            variant="destructive"
            className="h-11 md:h-9"
            disabled={deleting}
            onClick={() =>
              startDeleting(async () => {
                await onDelete();
                onClose();
              })
            }
          >
            {deleting && <Spinner aria-hidden />}
            {action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
