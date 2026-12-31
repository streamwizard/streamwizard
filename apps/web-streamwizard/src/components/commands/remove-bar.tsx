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
  AlertDialogTrigger,
  Button,
  IconButton,
  Spinner,
} from "@repo/ui";
import { Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { deleteCommands } from "@/actions/commands/remove";
import { useActionTransition } from "@/hooks/use-action-transition";
import { removeText, type RemovableEntry, removeId } from "@/lib/commands/table";

type RemoveBarProps = {
  entries: readonly RemovableEntry[];
  /** Null when all of them are selected already. */
  onSelectAll: (() => void) | null;
  onClear(): void;
};

/** What to do with the selected commands. Stays in sight while scrolling. */
export function RemoveBar({ entries, onSelectAll, onClear }: RemoveBarProps) {
  const [pending, startTransition] = useActionTransition();
  const what = `${entries.length} ${entries.length === 1 ? "command" : "commands"}`;
  const remove = () =>
    startTransition(async () => {
      const { error } = await deleteCommands(entries.map(removeId));
      // What is still there stays selected.
      if (error) return void toast.error(error);
      toast.success(`${what} removed`);
      onClear();
    });

  return (
    <div
      data-selection-bar
      role="region"
      aria-label="Selected commands"
      className="bg-popover text-popover-foreground sticky bottom-[calc(1rem+var(--cookie-banner-space,0px))] z-10 mx-auto flex w-full max-w-md items-center gap-1 rounded-xl border p-1 pl-3 shadow-lg sm:gap-2 sm:p-2 sm:pl-4"
    >
      <p className="mr-auto text-sm font-medium whitespace-nowrap tabular-nums" aria-live="polite">
        {entries.length} selected
      </p>
      {onSelectAll && (
        <Button variant="ghost" size="sm" className="h-11 max-sm:px-2 md:h-8" onClick={onSelectAll}>
          Select all
        </Button>
      )}
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="outline" size="sm" className="h-11 md:h-8" disabled={pending}>
            {pending ? <Spinner /> : <Trash2 aria-hidden />}
            Remove
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {what}?</AlertDialogTitle>
            <AlertDialogDescription>{removeText(entries)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep {entries.length === 1 ? "it" : "them"}</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <IconButton variant="ghost" label="Clear selection" onClick={onClear}>
        <X />
      </IconButton>
    </div>
  );
}
