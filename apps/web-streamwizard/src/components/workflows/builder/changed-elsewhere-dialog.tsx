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
  Button,
} from "@repo/ui";

type ChangedElsewhereDialogProps = {
  open: boolean;
  onCancel(): void;
  onLoadNewer(): void;
  onSaveMine(): void;
};

/** A save on top of a version another tab saved: nothing is saved until the streamer picks which one to keep. */
export function ChangedElsewhereDialog({ open, onCancel, onLoadNewer, onSaveMine }: ChangedElsewhereDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle data-record="true">This workflow was changed somewhere else</AlertDialogTitle>
          <AlertDialogDescription data-record="true">
            Another tab or device saved it after you opened it here. Load the newer version and lose the edits on this page, or save yours over it.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Not now</AlertDialogCancel>
          <Button type="button" variant="outline" onClick={onLoadNewer}>
            Load the newer one
          </Button>
          <AlertDialogAction onClick={onSaveMine}>Save mine</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
