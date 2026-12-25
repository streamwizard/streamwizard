"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Switch } from "@repo/ui";
import type { DiscordServerSwitch } from "@repo/supabase/queries/discord/servers/settings";
import { setDiscordFeature } from "@/actions/discord/features";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";

interface FeatureSwitchProps {
  guildId: string;
  feature: DiscordServerSwitch;
  label: string;
  enabled: boolean;
  /** The id of the text that says why it can't go on yet. It can always go off. */
  missingId?: string;
}

export function FeatureSwitch({ guildId, feature, label, enabled: saved, missingId }: FeatureSwitchProps) {
  const [enabled, setEnabled] = useState(saved);
  const [pending, startTransition] = useActionTransition();

  function toggle(next: boolean) {
    if (pending) return;
    setEnabled(next);
    startTransition(async () => {
      const answer = await requestOrFail(
        () => setDiscordFeature({ guildId, feature, enabled: next }),
        (error) => ({ success: false as const, error }),
        `StreamWizard didn't answer. Reload the page to see if ${label} is ${next ? "on" : "off"} before you try again.`,
      );
      if (!answer.success) {
        setEnabled(!next);
        toast.error(answer.error, { duration: 10_000 });
      } else if (answer.botKnows) {
        toast.success(`${label} is ${next ? "on" : "off"}.`);
      } else {
        toast.success(`${label} is ${next ? "on" : "off"}. It can take up to a minute before the bot knows.`);
      }
    });
  }

  return (
    <Switch
      checked={enabled}
      // Not while it saves: a disabled switch loses the focus of whoever uses a keyboard.
      disabled={missingId !== undefined && !enabled}
      aria-busy={pending}
      className="aria-busy:opacity-50"
      onCheckedChange={toggle}
      aria-label={`${label}, on or off`}
      aria-describedby={missingId}
    />
  );
}
