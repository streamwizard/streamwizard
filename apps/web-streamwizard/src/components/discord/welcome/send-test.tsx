"use client";

import { Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@repo/ui";
import { testDiscordWelcome } from "@/actions/discord/welcome";
import { useActionTransition } from "@/hooks/use-action-transition";

interface SendTestProps {
  guildId: string;
  canTest: boolean;
  /** Something on the page isn't saved, and the bot only knows what is. */
  unsaved: boolean;
}

/** Posts the saved welcome message in its channel. */
export function SendTest({ guildId, canTest, unsaved }: SendTestProps) {
  const [pending, startTransition] = useActionTransition();
  const why = !canTest
    ? "Pick a channel and save first. Then you can post a test."
    : unsaved
      ? "Save your changes first. The test posts what is saved."
      : "Posts it in the channel as if you just joined. Nobody gets a ping.";

  const send = () =>
    startTransition(async () => {
      const answer = await testDiscordWelcome({ guildId });
      if (answer.success) toast.success("The test is in your channel.");
      else toast.error(answer.error, { duration: 10_000 });
    }, "StreamWizard didn't answer. Look in the channel before you send another one.");

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" variant="outline" className="h-11 md:h-9" disabled={pending || !canTest || unsaved} aria-describedby="send-test-hint" onClick={send}>
        <Send aria-hidden />
        {pending ? "Sending…" : "Send a test"}
      </Button>
      <p id="send-test-hint" className="text-muted-foreground min-w-0 flex-1 basis-48 text-sm" data-record="true">
        {why}
      </p>
    </div>
  );
}
