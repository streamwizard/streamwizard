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
import Link from "next/link";
import { type ReactNode, useState } from "react";
import type { UsedIn } from "@/lib/values/used-in";
import { RESET_TEXT, type ResetPolicy } from "./reset-select";

/** "Used in Death counter and 2 more", or why nothing happens to it: no workflow yet, or none that is on. */
function UsedInText({ usedIn }: { usedIn: UsedIn }) {
  const [first, ...rest] = [...usedIn].sort((a, b) => Number(b.enabled) - Number(a.enabled));
  if (!first) return <>No workflow uses it yet</>;
  return (
    <>
      Used in{" "}
      <Link href={`/dashboard/workflows/${first.id}`} className="underline underline-offset-4">
        {first.name}
      </Link>
      {rest.length > 0 && ` and ${rest.length} more`}
      {!first.enabled && (rest.length > 0 ? ", all switched off" : ", which is switched off")}
    </>
  );
}

type ValueRowProps = {
  name: string;
  resetPolicy: ResetPolicy;
  usedIn: UsedIn;
  /** What is lost, for the question before deleting. */
  deleteText: string;
  onEdit(): void;
  onDelete(): void;
  /** The value itself, or the button to see it. */
  control: ReactNode;
  children?: ReactNode;
};

/** One saved value in a list: its name, what happens to it, the value, and a menu. */
export function ValueRow({ name, resetPolicy, usedIn, deleteText, onEdit, onDelete, control, children }: ValueRowProps) {
  const [confirming, setConfirming] = useState(false);
  const reset = RESET_TEXT[resetPolicy];

  return (
    <li className="p-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-40 flex-1 space-y-0.5">
          <h3 className="text-sm font-medium [overflow-wrap:anywhere]">{name}</h3>
          <p className="text-muted-foreground text-sm [overflow-wrap:anywhere]">
            {reset && `${reset} · `}
            <UsedInText usedIn={usedIn} />
          </p>
        </div>
        <div className="flex w-full min-w-0 items-center justify-between gap-2 sm:w-auto sm:max-w-full">
          {control}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label={`More for ${name}`} variant="ghost">
                <EllipsisVertical />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem className="min-h-11 md:min-h-0" onSelect={onEdit}>
                <Pencil aria-hidden />
                Edit
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" className="min-h-11 md:min-h-0" onSelect={() => setConfirming(true)}>
                <Trash2 aria-hidden />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {children}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
            <AlertDialogDescription>{deleteText} You can&apos;t undo this.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={onDelete}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}
