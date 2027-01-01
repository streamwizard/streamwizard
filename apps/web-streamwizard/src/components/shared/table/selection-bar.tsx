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
import { useActionTransition } from "@/hooks/use-action-transition";

type SelectionBarProps = {
  count: number;
  /** One of them, like "command". */
  what: string;
  /** The button, and what the message after it says. */
  action: { label: string; done: string };
  /** What is lost, for the question before it. */
  text: string;
  onRemove(): Promise<{ error: string | null }>;
  /** Null when all of them are selected already. */
  onSelectAll: (() => void) | null;
  onClear(): void;
};

/** What to do with the selected rows of a table. Stays in sight while scrolling. */
export function SelectionBar({ count, what, action, text, onRemove, onSelectAll, onClear }: SelectionBarProps) {
  const [pending, startTransition] = useActionTransition();
  const things = `${count} ${what}${count === 1 ? "" : "s"}`;
  const remove = () =>
    startTransition(async () => {
      const { error } = await onRemove();
      // What is still there stays selected.
      if (error) return void toast.error(error);
      toast.success(`${things} ${action.done}`);
      onClear();
    });

  return (
    <div
      data-selection-bar
      role="region"
      aria-label={`Selected ${what}s`}
      className="bg-popover text-popover-foreground sticky bottom-[calc(1rem+var(--cookie-banner-space,0px))] z-10 mx-auto flex w-full max-w-md items-center gap-1 rounded-xl border p-1 pl-3 shadow-lg sm:gap-2 sm:p-2 sm:pl-4"
    >
      <p className="mr-auto text-sm font-medium whitespace-nowrap tabular-nums" aria-live="polite">
        {count} selected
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
            {action.label}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{action.label} {things}?</AlertDialogTitle>
            <AlertDialogDescription>{text}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep {count === 1 ? "it" : "them"}</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>{action.label}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <IconButton variant="ghost" label="Clear selection" onClick={onClear}>
        <X />
      </IconButton>
    </div>
  );
}
