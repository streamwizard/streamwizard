"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createDiscordMessage } from "@/actions/discord/messages";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";
import type { NEW_MESSAGE_IDS } from "@/lib/discord/messages/starting-points";
import { discordServerPath } from "@/lib/discord/pages";

export type NewMessageId = (typeof NEW_MESSAGE_IDS)[number];

/** Makes a message from a starting point and opens it. Nothing goes to Discord. */
export function useNewMessage(guildId: string) {
  const router = useRouter();
  const [pending, startTransition] = useActionTransition();
  const create = (start: NewMessageId) =>
    startTransition(async () => {
      const answer = await requestOrFail(
        () => createDiscordMessage({ guildId, start }),
        (error) => ({ success: false as const, error }),
        "StreamWizard didn't answer. Reload the page to see if the new message is there before you try again.",
      );
      if (answer.success) router.push(discordServerPath(guildId, `messages/${answer.id}`));
      else toast.error(answer.error, { duration: 10_000 });
    });
  return { pending, create };
}
