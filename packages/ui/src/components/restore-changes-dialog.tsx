"use client";

import type { ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/alert-dialog";

/** "3 minutes ago", give or take: enough to judge whether the copy is worth keeping. */
export function savedAgo(iso: string | null): string {
  if (!iso) return "earlier";
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "earlier";

  const minutes = Math.round((Date.now() - then) / 60_000);
  if (minutes < 1) return "less than a minute ago";
  if (minutes === 1) return "a minute ago";
  if (minutes < 60) return `${minutes} minutes ago`;

  const hours = Math.round(minutes / 60);
  if (hours === 1) return "an hour ago";
  if (hours < 24) return `${hours} hours ago`;

  const days = Math.round(hours / 24);
  return days === 1 ? "a day ago" : `${days} days ago`;
}

interface RestoreChangesDialogProps {
  open: boolean;
  onRestore: () => void;
  onDiscard: () => void;
  /** What was kept, from when, and what restoring it does. */
  children: ReactNode;
}

/** Offers changes an editor kept but never saved. */
export function RestoreChangesDialog({ open, onRestore, onDiscard, children }: RestoreChangesDialogProps) {
  return (
    // Only the buttons answer it: Escape would throw away the unsaved changes.
    <AlertDialog open={open}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Pick up where you left off?</AlertDialogTitle>
          <AlertDialogDescription>{children}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onDiscard}>Use the saved one</AlertDialogCancel>
          <AlertDialogAction onClick={onRestore}>Restore my changes</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
