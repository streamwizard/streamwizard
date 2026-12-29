"use client";

import { Button, cn, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@repo/ui";
import type { FormEvent, ReactNode } from "react";
import { FieldError } from "@/components/shared/commands/field-error";

type FormWindowProps = {
  title: string;
  description: string;
  /** Something was typed: a click beside the window doesn't throw it away. */
  isChanged: boolean;
  /** What is wrong with all of it, above the buttons. */
  error: string | undefined;
  submitLabel: string;
  pending: boolean;
  onSubmit(event: FormEvent): void;
  onClose(): void;
  className?: string;
  children: ReactNode;
};

/** A window with a form. Only the middle scrolls, so the title and the save button stay in view. */
export function FormWindow({ title, description, isChanged, error, submitLabel, pending, onSubmit, onClose, className, children }: FormWindowProps) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={cn("flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-clip p-0", className)} onInteractOutside={(event) => isChanged && event.preventDefault()}>
        <DialogHeader className="border-b p-4 text-left sm:px-6">
          <DialogTitle className="pr-6 leading-snug [overflow-wrap:anywhere]">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1 overflow-y-auto p-4 md:p-0">{children}</div>
          <div className="space-y-3 border-t p-4 sm:px-6">
            <FieldError>{error}</FieldError>
            <DialogFooter className="flex-row justify-end">
              <Button type="button" variant="ghost" className="h-11 md:h-9" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" className="h-11 md:h-9" disabled={pending}>
                {pending ? "Saving…" : submitLabel}
              </Button>
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
