"use client";

import type { ComponentProps } from "react";
import { FaDiscord } from "react-icons/fa";
import { toast } from "sonner";
import { Button } from "@repo/ui";
import type { DiscordServerSwitch } from "@repo/supabase/queries/discord/servers/settings";
import { startDiscordInstall } from "@/actions/discord/install";
import { useActionTransition } from "@/hooks/use-action-transition";

interface AddBotButtonProps extends Pick<ComponentProps<typeof Button>, "type" | "variant" | "size" | "className" | "disabled"> {
  children: string;
  /** Adds the bot to this server again, with every permission it needs there. Left out: they pick a server at Discord. */
  guildId?: string;
  /** The feature that misses a permission. */
  feature?: DiscordServerSwitch;
}

/** Leaves for Discord's own screen, which sends them back to our page. */
export function AddBotButton({ guildId, feature, children, disabled, ...button }: AddBotButtonProps) {
  const [pending, startTransition] = useActionTransition();

  function open() {
    startTransition(async () => {
      const answer = await startDiscordInstall({ guildId, feature });
      if (answer.success) window.location.assign(answer.url);
      else toast.error(answer.error, { duration: 10_000 });
    }, "StreamWizard didn't answer, so Discord didn't open. Check your connection and try again.");
  }

  return (
    <Button {...button} disabled={disabled || pending} onClick={open}>
      <FaDiscord aria-hidden className="h-4 w-4" />
      {children}
    </Button>
  );
}
