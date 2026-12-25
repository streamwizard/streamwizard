"use client";

import type { ReactNode } from "react";
import { toast } from "sonner";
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
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";

/** For whoever shows the question. */
export interface QuestionProps {
  open: boolean;
  onOpenChange(open: boolean): void;
}

interface AskFirstProps extends QuestionProps {
  title: string;
  /** What happens, and what stays. */
  children: ReactNode;
  confirm: string;
  /** On the button while it runs. */
  busy: string;
  action(): Promise<{ success: true } | { success: false; error: string }>;
  done: string;
  /** What to do when nobody knows if it worked. */
  lostAnswer: string;
  onDone?(): void;
}

/** Asks once more before a message goes away somewhere. */
export function AskFirst({ title, children, confirm, busy, action, done, lostAnswer, onDone, open, onOpenChange }: AskFirstProps) {
  const [pending, startTransition] = useActionTransition();

  const run = () =>
    startTransition(async () => {
      const answer = await requestOrFail(action, (error) => ({ success: false as const, error }), lostAnswer);
      onOpenChange(false);
      if (!answer.success) {
        toast.error(answer.error, { duration: 10_000 });
        return;
      }
      toast.success(done);
      onDone?.();
    });

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{children}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Keep it</AlertDialogCancel>
          <AlertDialogAction
            disabled={pending}
            onClick={(event) => {
              // Stays open until the answer is there.
              event.preventDefault();
              run();
            }}
          >
            {pending ? busy : confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
