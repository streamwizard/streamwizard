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
  Label,
  Textarea,
} from "@repo/ui";
import { useState } from "react";

interface ReasonDialogProps {
  title: string;
  description: string;
  confirmLabel: string;
  pending: boolean;
  onCancel(): void;
  onConfirm(note: string): void;
}

/** Asks for the reason the maker will read, before saying no. Mounted only while it's open, so it starts empty. */
export function ReasonDialog({ title, description, confirmLabel, pending, onCancel, onConfirm }: ReasonDialogProps) {
  const [note, setNote] = useState("");
  return (
    <AlertDialog open onOpenChange={(open) => !open && !pending && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-2">
          <Label htmlFor="review-note">Why? The maker reads this.</Label>
          <Textarea id="review-note" value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending || note.trim().length < 5}
            onClick={(event) => {
              // Stay open until the answer is in, so a failure isn't hidden behind a closed dialog.
              event.preventDefault();
              onConfirm(note);
            }}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
