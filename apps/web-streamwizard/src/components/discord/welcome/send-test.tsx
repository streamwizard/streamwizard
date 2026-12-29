"use client";

import { useState } from "react";
import { Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@repo/ui";
import type { testDiscordWelcome } from "@/actions/discord/welcome";
import type { SettingsForm } from "@/components/discord/parts/use-settings-form";
import { useActionTransition } from "@/hooks/use-action-transition";
import { cn } from "@/lib/utils";

interface SendTestProps {
  guildId: string;
  /** Has the bot post what is saved. */
  test: typeof testDiscordWelcome;
  /** The channel they picked, saved or not. */
  channelId: string | null;
  /** A message and a channel are saved, so the bot has something to post. */
  canTest: boolean;
  /** Saving also switches the message on, which a test shouldn't do unasked. */
  switchesOn: boolean;
  form: Pick<SettingsForm<object>, "dirty" | "pending" | "saveThen">;
}

/** Posts the message in its channel. The bot only knows what is saved, so it saves first when something changed. */
export function SendTest({ guildId, test, channelId, canTest, switchesOn, form }: SendTestProps) {
  const [pending, startTransition] = useActionTransition();
  const [asked, setAsked] = useState(false);
  const missing = !channelId ? "Pick a channel first." : switchesOn ? "Save and switch it on first." : !canTest && !form.dirty ? "Change something and save it first." : null;

  const send = () =>
    startTransition(async () => {
      const answer = await test({ guildId });
      if (answer.success) toast.success("The test is in your channel.");
      else toast.error(answer.error, { duration: 10_000 });
    }, "StreamWizard didn't answer. Look in the channel before you send another one.");

  const press = () => {
    setAsked(true);
    if (missing) return;
    if (form.dirty) form.saveThen(send);
    else send();
  };

  return (
    // A phone has room for this or for the save buttons, and saving comes first.
    <div className={cn("flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1", form.dirty && "max-sm:hidden")}>
      <Button type="button" variant="outline" size="sm" className="h-11 md:h-8" disabled={pending || form.pending} aria-describedby="send-test-hint" onClick={press}>
        <Send aria-hidden />
        {pending ? "Sending…" : form.dirty && !missing ? "Save and send a test" : "Send a test"}
      </Button>
      <p id="send-test-hint" role="status" className={cn("min-w-0 text-sm", asked && missing ? "text-amber-800 dark:text-amber-400" : "text-muted-foreground")} data-record="true">
        {asked && missing ? missing : "Nobody gets a ping."}
      </p>
    </div>
  );
}
