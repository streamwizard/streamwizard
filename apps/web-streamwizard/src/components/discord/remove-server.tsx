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
import { DISCORD_HOME } from "@/lib/discord/pages";

/** Also for a server the bot already left. */
const WHAT_GOES =
  "Everything we saved about this server goes: settings, messages, tickets with their files, who came in through which invite link, and the list of viewers who connected Twitch and Discord here. What is posted in Discord stays there. Your workflows stay too, and so does the connection each viewer made, because it also works in other servers. This can't be undone.";

export function whatDeletingDoes(botIsIn: boolean): string {
  return botIsIn ? `The bot takes back the roles it gave and leaves your server. ${WHAT_GOES}` : WHAT_GOES;
}

const CHOICES = {
  remove: {
    action: removeDiscordBot,
    title: "Remove the bot",
    text: "The bot leaves your server. We keep your settings for 30 days.",
    details: () => "The bot takes back the roles it gave and leaves your server. We keep your settings for 30 days, in case you add it again.",
    question: (server: string) => `Remove the bot from ${server}?`,
    button: "Remove the bot",
    busy: "Removing…",
    result: "removed",
  },
  delete: {
    action: deleteDiscordServerData,
    title: "Delete this server's data",
    text: "Everything we saved about this server goes. This can't be undone.",
    details: whatDeletingDoes,
    question: (server: string) => `Delete everything about ${server}?`,
    button: "Delete everything",
    busy: "Deleting…",
    result: "deleted",
  },
} as const satisfies Record<string, { result: DiscordResult } & Record<string, unknown>>;

/** The way out, in every state a server can be in. */
export function RemoveServer({ guildId, name, botIsIn }: { guildId: string; name: string; botIsIn: boolean }) {
  return (
    <section aria-labelledby="danger-zone" className="space-y-3">
      <h2 id="danger-zone" className="text-destructive text-lg font-semibold" data-record="true">
        Danger zone
      </h2>
      <Card className="border-destructive/40 divide-destructive/20 gap-0 divide-y py-0">
        {botIsIn && <Choice choice="remove" guildId={guildId} name={name} botIsIn />}
        <Choice choice="delete" guildId={guildId} name={name} botIsIn={botIsIn} />
      </Card>
    </section>
  );
}

function Choice({ choice, guildId, name, botIsIn }: { choice: keyof typeof CHOICES; guildId: string; name: string; botIsIn: boolean }) {
  const { action, title, text, details, question, button, busy, result } = CHOICES[choice];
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
        variant="outline"
        size="sm"
        className="border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive h-11 shrink-0 md:h-8"
        disabled={pending}
        onClick={() => setConfirming(true)}
      >
        {pending ? busy : button}
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{question(name)}</AlertDialogTitle>
            <AlertDialogDescription>{details(botIsIn)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirm}>
              {button}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
