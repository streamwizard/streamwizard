"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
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
  Card,
} from "@repo/ui";
import { deleteDiscordServerData, removeDiscordBot } from "@/actions/discord/servers";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { DiscordResult } from "@/lib/discord/results";
import { DISCORD_HOME } from "@/lib/discord/tabs";

/** Also for a server the bot already left. */
const WHAT_GOES =
  "Everything we saved about this server goes: settings, messages, tickets with their files, who came in through which invite link, and the list of viewers who connected Twitch and Discord here. What is posted in Discord stays there. Your workflows stay too, and so does the connection each viewer made, because it also works in other servers. This can't be undone.";

const CHOICES = {
  remove: {
    action: removeDiscordBot,
    title: "Remove the bot",
    text: "The bot takes back the roles it gave and leaves your server. We keep your settings for 30 days, in case you add it again.",
    question: (server: string) => `Remove the bot from ${server}?`,
    button: "Remove the bot",
    busy: "Removing…",
    result: "removed",
  },
  delete: {
    action: deleteDiscordServerData,
    title: "Delete this server's data",
    text: `The bot takes back the roles it gave and leaves your server. ${WHAT_GOES}`,
    question: (server: string) => `Delete everything about ${server}?`,
    button: "Delete everything",
    busy: "Deleting…",
    result: "deleted",
  },
} as const satisfies Record<string, { result: DiscordResult } & Record<string, unknown>>;

/** The way out, in every state a server can be in. */
export function RemoveServer({ guildId, name, botIsIn }: { guildId: string; name: string; botIsIn: boolean }) {
  return (
    <section className="space-y-3">
      <h2 className="font-medium">Stop using the bot here</h2>
      <Card className="gap-0 divide-y py-0">
        {botIsIn && <Choice choice="remove" guildId={guildId} name={name} />}
        <Choice choice="delete" guildId={guildId} name={name} text={botIsIn ? CHOICES.delete.text : WHAT_GOES} />
      </Card>
    </section>
  );
}

function Choice({ choice, guildId, name, text = CHOICES[choice].text }: { choice: keyof typeof CHOICES; guildId: string; name: string; text?: string }) {
  const { action, title, question, button, busy, result } = CHOICES[choice];
  const router = useRouter();
  const [pending, startTransition] = useActionTransition();
  const [confirming, setConfirming] = useState(false);

  function confirm() {
    startTransition(async () => {
      const answer = await action({ guildId });
      if (answer.success) router.push(`${DISCORD_HOME}?result=${result}`);
      else toast.error(answer.error, { duration: 10_000 });
    }, "StreamWizard didn't answer. Reload the page to see if it worked before you try again.");
  }

  return (
    <div className="flex flex-col items-start gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="space-y-1">
        <h3 className="text-sm font-medium" data-record="true">
          {title}
        </h3>
        <p className="text-muted-foreground text-sm" data-record="true">
          {text}
        </p>
      </div>
      <Button
        variant={choice === "delete" ? "destructive" : "outline"}
        size="sm"
        className="h-11 shrink-0 md:h-8"
        disabled={pending}
        onClick={() => setConfirming(true)}
      >
        {pending ? busy : button}
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{question(name)}</AlertDialogTitle>
            <AlertDialogDescription>{text}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction variant={choice === "delete" ? "destructive" : "default"} onClick={confirm}>
              {button}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
