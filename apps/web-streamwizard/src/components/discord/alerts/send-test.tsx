"use client";

import { toast } from "sonner";
import { Send } from "lucide-react";
import { Button } from "@repo/ui";
import { testDiscordAlert } from "@/actions/discord/alerts";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { AlertDraft } from "@/lib/discord/alerts/alert";

interface SendTestProps {
  guildId: string;
  broadcasterId: string;
  draft: Pick<AlertDraft, "channelId" | "text">;
}

/** Posts what is in the form right now, so it can be tried before it is saved. */
export function SendTest({ guildId, broadcasterId, draft: { channelId, text } }: SendTestProps) {
  const [pending, startTransition] = useActionTransition();

  function send() {
    if (!channelId) {
      toast.error("Pick the Discord channel first. The test goes there.");
      return;
    }
    startTransition(async () => {
      const answer = await testDiscordAlert({ guildId, broadcasterId, channelId, text });
      if (answer.success) toast.success(`The test is in #${answer.channelName}. It pinged nobody. Delete it in Discord when you've seen it.`);
      else toast.error(answer.error, { duration: 10_000 });
    }, "StreamWizard didn't answer. Look in the channel to see if the test is there before you send another one.");
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <Button type="button" variant="outline" size="sm" className="h-11 md:h-8" disabled={pending} onClick={send}>
        <Send aria-hidden className="h-4 w-4" />
        {pending ? "Sending…" : "Send a test"}
      </Button>
      <p className="text-muted-foreground min-w-0 text-xs" data-record="true">
        Goes to the channel you picked. Pings nobody.
      </p>
    </div>
  );
}
