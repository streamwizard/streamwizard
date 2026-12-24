"use client";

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
import { deleteDiscordMessage } from "@/actions/discord/messages";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";
import type { MessageSummary } from "@/lib/discord/messages/view";

interface DeleteMessageProps {
  guildId: string;
  message: Pick<MessageSummary, "id" | "name" | "status" | "times">;
  open: boolean;
  onOpenChange(open: boolean): void;
  onDeleted?(): void;
}

/** Asks before a message goes, and says what goes with it. */
export function DeleteMessage({ guildId, message: { id, name, status, times }, open, onOpenChange, onDeleted }: DeleteMessageProps) {
  const [pending, startTransition] = useActionTransition();

  function remove() {
    startTransition(async () => {
      const answer = await requestOrFail(
        () => deleteDiscordMessage({ guildId, id }),
        (error) => ({ success: false as const, error }),
        "StreamWizard didn't answer. Reload the page to see if it's gone before you try again.",
      );
      onOpenChange(false);
      if (!answer.success) {
        toast.error(answer.error, { duration: 10_000 });
        return;
      }
      toast.success("Message deleted.");
      onDeleted?.();
    });
  }

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            {status === "draft" ? "It isn't in Discord, so nobody there notices." : "The bot also takes it out of Discord."}
            {times.length > 0 && " It stops going out by itself. What it sent that way stays in the channel."} This can&apos;t be undone.
            {status !== "draft" && " Want to use it again later? Make a copy first."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Keep it</AlertDialogCancel>
          <AlertDialogAction
            disabled={pending}
            onClick={(event) => {
              // Stays open until the answer is there.
              event.preventDefault();
              remove();
            }}
          >
            {pending ? "Deleting…" : status === "draft" ? "Delete" : "Delete and take out of Discord"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
