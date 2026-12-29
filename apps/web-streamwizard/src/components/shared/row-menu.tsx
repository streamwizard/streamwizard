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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
} from "@repo/ui";
import { EllipsisVertical, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";

type RowMenuProps = {
  /** What the row is about, for a screen reader. */
  name: string;
  onEdit?(): void;
  /** Left out when there is nothing to delete. It asks first: `title` is the question, `text` says what is lost. */
  remove?: { label: string; title: string; text: string; onConfirm(): void };
};

/** The menu at the end of a row in a list: Edit, and Delete behind a question. */
export function RowMenu({ name, onEdit, remove }: RowMenuProps) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton label={`More for ${name}`} variant="ghost">
            <EllipsisVertical />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {onEdit && (
            <DropdownMenuItem className="min-h-11 md:min-h-0" onSelect={onEdit}>
              <Pencil aria-hidden />
              Edit
            </DropdownMenuItem>
          )}
          {onEdit && remove && <DropdownMenuSeparator />}
          {remove && (
            <DropdownMenuItem variant="destructive" className="min-h-11 md:min-h-0" onSelect={() => setConfirming(true)}>
              <Trash2 aria-hidden />
              {remove.label}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {remove && (
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{remove.title}</AlertDialogTitle>
              <AlertDialogDescription>{remove.text}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it</AlertDialogCancel>
              <AlertDialogAction onClick={remove.onConfirm}>{remove.label}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
