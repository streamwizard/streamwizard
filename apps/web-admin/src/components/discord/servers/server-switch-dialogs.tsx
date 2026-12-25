"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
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
  Label,
  Textarea,
} from "@repo/ui";
import { blockServerAction, unblockServerAction } from "@/actions/discord/servers";
import { toastResult } from "@/components/discord/toast-result";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { DiscordActionResult } from "@/lib/discord/action";
import type { StreamerServer } from "@/types/discord";
import { serverName } from "./server-state";

interface SwitchDialogProps {
  server: StreamerServer;
  onClose: () => void;
}

/** Runs the action. A failure keeps the dialog open, a success closes it and reloads the list. */
function useSwitch(onClose: () => void) {
  const router = useRouter();
  const [pending, startTransition] = useActionTransition();
  const run = (action: () => Promise<DiscordActionResult>, done: string) =>
    startTransition(async () => {
      if (!toastResult(await action(), done)) return;
      onClose();
      router.refresh();
    });
  return { pending, run };
}

export function TurnOffServerDialog({ server, onClose }: SwitchDialogProps) {
  const id = useId();
  const { pending, run } = useSwitch(onClose);
  const [reason, setReason] = useState(server.block?.reason ?? "");
  const name = serverName(server);

  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && onClose()} dismissible={!pending}>
      <ResponsiveDialogContent className="sm:max-w-[460px]">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle className="[overflow-wrap:anywhere]">Turn the bot off in {name}?</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            {server.botIsIn && "The bot leaves the server right away. "}
            Nobody can add it there again until you allow it. The owner&apos;s invite and their other servers stay as they are.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <div className="space-y-1.5 py-1">
          <Label htmlFor={`${id}-reason`}>Reason</Label>
          <Textarea
            id={`${id}-reason`}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
            rows={3}
            placeholder="What happened. Only staff see this."
          />
        </div>
        {/* Primary button on top in the phone drawer, like the desktop footer puts it last. */}
        <ResponsiveDialogFooter className="max-md:flex-col-reverse">
          <Button variant="outline" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={pending || !reason.trim()}
            onClick={() => run(() => blockServerAction({ guildId: server.guildId, reason }), `The bot is off in ${name}.`)}
          >
            {pending ? "Turning off…" : "Turn off"}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

export function AllowServerDialog({ server, onClose }: SwitchDialogProps) {
  const { pending, run } = useSwitch(onClose);
  const name = serverName(server);

  return (
    <AlertDialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="[overflow-wrap:anywhere]">Allow the bot in {name} again?</AlertDialogTitle>
          <AlertDialogDescription>
            {server.botIsIn
              ? "The bot is still in it. With an owner who is invited, it goes on from now with the settings it had."
              : "The bot doesn't come back by itself. Someone who is invited can add it there again."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={pending}
            onClick={(event) => {
              // Stay open until the action answers, so a failure isn't hidden behind a closed dialog.
              event.preventDefault();
              run(() => unblockServerAction({ guildId: server.guildId }), `The bot is allowed in ${name} again.`);
            }}
          >
            {pending ? "Allowing…" : "Allow again"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
