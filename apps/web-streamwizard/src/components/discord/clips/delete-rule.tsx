"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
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
import { deleteDiscordClipRule } from "@/actions/discord/clips";
import { useActionTransition } from "@/hooks/use-action-transition";

export function DeleteRule({ guildId, ruleId, isLast }: { guildId: string; ruleId: string; isLast: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useActionTransition();

  function confirm() {
    startTransition(async () => {
      const answer = await deleteDiscordClipRule({ guildId, ruleId });
      if (answer.success) toast.success(isLast ? "Rule deleted, and clips are off." : "Rule deleted.");
      else toast.error(answer.error, { duration: 10_000 });
    }, "StreamWizard didn't answer. Reload the page to see if the rule is gone before you try again.");
  }

  return (
    <>
      <Button type="button" variant="ghost" size="sm" className="text-muted-foreground h-11 md:h-8" disabled={pending} onClick={() => setConfirming(true)}>
        <Trash2 aria-hidden className="h-4 w-4" />
        {pending ? "Deleting…" : "Delete rule"}
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this rule?</AlertDialogTitle>
            <AlertDialogDescription>
              No new clips go to its channel{isLast ? ", and clips switch off" : ""}. What the bot already posted stays in Discord, but disappears from the list here.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirm}>
              Delete rule
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
