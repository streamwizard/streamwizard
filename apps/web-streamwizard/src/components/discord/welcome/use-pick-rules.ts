"use client";

import { toast } from "sonner";
import { pickDiscordRules } from "@/actions/discord/welcome";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";

/** Changes which message has the rules. Null: none has. */
export function usePickRules(guildId: string) {
  const [pending, startTransition] = useActionTransition();
  const pick = (messageId: string | null, done: string) =>
    startTransition(async () => {
      const answer = await requestOrFail(
        () => pickDiscordRules({ guildId, messageId }),
        (error) => ({ success: false as const, error }),
        "StreamWizard didn't answer. Reload the page to see which message has your rules before you try again.",
      );
      if (answer.success) toast.success(done);
      else toast.error(answer.error, { duration: 10_000 });
    });
  return { pending, pick };
}
