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
import { EllipsisVertical, Pencil, Share2, Trash2, Workflow } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

type RowMenuProps = {
  /** What the row is about, for a screen reader. */
  name: string;
  onEdit?(): void;
  /** The workflow behind the row, when there is one to open. */
  workflowHref?: string;
  /** Where the workflow is shared with other streamers. */
  shareHref?: string;
  /** Left out when there is nothing to delete. It asks first: `title` is the question, `text` says what is lost. */
  remove?: { label: string; title: string; text: string; onConfirm(): void };
};

/** The menu at the end of a row in a list: Edit, its workflow, and Delete behind a question. */
export function RowMenu({ name, onEdit, workflowHref, shareHref, remove }: RowMenuProps) {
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
          {workflowHref && (
            <DropdownMenuItem asChild className="min-h-11 md:min-h-0">
              <Link href={workflowHref}>
                <Workflow aria-hidden />
                Open workflow
              </Link>
            </DropdownMenuItem>
          )}
          {shareHref && (
            <DropdownMenuItem asChild className="min-h-11 md:min-h-0">
              <Link href={shareHref}>
                <Share2 aria-hidden />
                Share
              </Link>
            </DropdownMenuItem>
          )}
          {(onEdit || workflowHref) && remove && <DropdownMenuSeparator />}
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
