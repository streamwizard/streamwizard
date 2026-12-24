"use client";

import { useRef, type ReactNode, type RefObject } from "react";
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
} from "@repo/ui";

interface ConfirmDialogProps {
  /** The button that asks. */
  trigger: ReactNode;
  title: string;
  description: string;
  action: string;
  cancel?: string;
  onConfirm: () => void;
  /** Where the keyboard goes on after a yes, for a button that is off or gone by then. */
  focusAfter?: RefObject<HTMLElement | null>;
}

/** For a button that ends something, so it asks first. */
export function ConfirmDialog({
  trigger,
  title,
  description,
  action,
  cancel = "Keep it",
  onConfirm,
  focusAfter,
}: ConfirmDialogProps) {
  const confirmedRef = useRef(false);

  const confirm = () => {
    confirmedRef.current = true;
    onConfirm();
  };
  const handleClosed = (event: Event) => {
    const confirmed = confirmedRef.current;
    confirmedRef.current = false;
    // Without this the focus goes back to the trigger, or is lost when that can't take it.
    if (!confirmed || !focusAfter?.current) return;
    event.preventDefault();
    focusAfter.current.focus();
  };

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent onCloseAutoFocus={handleClosed}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{cancel}</AlertDialogCancel>
          <AlertDialogAction onClick={confirm}>{action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
