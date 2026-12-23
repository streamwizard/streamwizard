"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@repo/ui";
import { TakeDownCheck } from "@/components/content/editor/linked-from";

interface TrashDialogProps {
  contentId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** On the site now, so the trash takes it down. */
  live: boolean;
  /** It has an update that waits for its time. */
  planned: boolean;
  onConfirm: () => void;
}

export function TrashDialog({ contentId, open, onOpenChange, live, planned, onConfirm }: TrashDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Move to the trash?</AlertDialogTitle>
          <AlertDialogDescription>
            {live
              ? "It comes off the site right away. You can restore it from the trash."
              : "You can restore it from the trash."}
            {planned && " The update you planned is cancelled."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <TakeDownCheck contentId={contentId}>
          {({ checking, breaks }) => (
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it</AlertDialogCancel>
              <AlertDialogAction onClick={onConfirm} disabled={checking}>
                {breaks ? "Take it down anyway" : "Move to trash"}
              </AlertDialogAction>
            </AlertDialogFooter>
          )}
        </TakeDownCheck>
      </AlertDialogContent>
    </AlertDialog>
  );
}
