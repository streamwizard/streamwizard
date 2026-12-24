"use client";

import { type ReactNode, useState } from "react";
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
  Button,
} from "@repo/ui";
import { useActionTransition } from "@/hooks/use-action-transition";

interface ConfirmButtonProps {
  /** On the button, and again on the one that does it. */
  label: string;
  icon?: ReactNode;
  title: string;
  /** What happens in Discord, and what stays. */
  description: string;
  action(): Promise<{ success: true } | { success: false; error: string }>;
  done: string;
  /** What to do when nobody knows if it worked. */
  lostAnswer: string;
  disabled?: boolean;
}

/** A button that asks once more before something goes away. */
export function ConfirmButton({ label, icon, title, description, action, done, lostAnswer, disabled }: ConfirmButtonProps) {
  const [asking, setAsking] = useState(false);
  const [pending, startTransition] = useActionTransition();

  const confirm = () =>
    startTransition(async () => {
      const answer = await action();
      if (answer.success) toast.success(done);
      else toast.error(answer.error, { duration: 10_000 });
    }, lostAnswer);

  return (
    <>
      <Button type="button" variant="ghost" size="sm" className="text-muted-foreground h-11 md:h-8" disabled={disabled || pending} onClick={() => setAsking(true)}>
        {icon}
        {pending ? "One moment…" : label}
      </Button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirm}>
              {label}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
