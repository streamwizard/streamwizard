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
import { removeDiscordAlert } from "@/actions/discord/alerts";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { SavedAlert } from "@/lib/discord/alerts/alert";

interface RemoveAlertProps {
  guildId: string;
  alert: SavedAlert;
  /** The only one, so alerts go off with it. */
  isLast: boolean;
}

export function RemoveAlert({ guildId, alert: { id, channel }, isLast }: RemoveAlertProps) {
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useActionTransition();

  function confirm() {
    startTransition(async () => {
      const answer = await removeDiscordAlert({ guildId, alertId: id });
      if (answer.success) toast.success(`The alert for ${channel.name} is gone${isLast ? ", and alerts are off" : ""}.`);
      else toast.error(answer.error, { duration: 10_000 });
    }, "StreamWizard didn't answer. Reload the page to see if the alert is gone before you try again.");
  }

  return (
    <>
      <Button type="button" variant="ghost" size="sm" className="text-muted-foreground h-11 md:h-8" disabled={pending} onClick={() => setConfirming(true)}>
        <Trash2 aria-hidden className="h-4 w-4" />
        {pending ? "Removing…" : "Remove"}
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove the alert for {channel.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The bot no longer posts when {channel.name} goes live{isLast ? ", and alerts switch off" : ""}. A post of a stream that is on now still changes when that stream ends.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirm}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
